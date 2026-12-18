/* SPX Gamma Field - dealer map math (pure). Black-Scholes gamma from mid-price IV when the feed has no greeks.
 * GEX per strike = gamma * OI(or today's volume) * 100 * S^2 * 1%  ($ per 1% move), calls +, puts -
 * (assumes dealers long calls / short puts, the usual public "GEX" convention - it is an estimate, not dealer positions). */
(function (root) {
  'use strict';
  const SQ2PI = Math.sqrt(2 * Math.PI);
  function ncdf(x) { // Abramowitz-Stegun 7.1.26 via erf
    const s = x < 0 ? -1 : 1, z = Math.abs(x) / Math.SQRT2, t = 1 / (1 + 0.3275911 * z);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-z * z);
    return 0.5 * (1 + s * y); }
  function bsPrice(S, K, iv, T, call) { const sd = iv * Math.sqrt(T); if (!(sd > 0)) return Math.max(0, call ? S - K : K - S);
    const d1 = (Math.log(S / K) + 0.5 * sd * sd) / sd, d2 = d1 - sd; return call ? S * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - S * ncdf(-d1); }
  function bsGamma(S, K, iv, T) { if (!(iv > 0) || !(T > 0)) return 0; const sd = iv * Math.sqrt(T), d1 = (Math.log(S / K) + 0.5 * sd * sd) / sd; return Math.exp(-d1 * d1 / 2) / SQ2PI / (S * sd); }
  function solveIV(S, K, T, price, call) { const intr = Math.max(0, call ? S - K : K - S);
    if (!(price > intr + 0.005) || !(T > 0)) return null; let lo = 0.01, hi = 5; if (bsPrice(S, K, hi, T, call) < price) return null;
    for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (bsPrice(S, K, m, T, call) < price) lo = m; else hi = m; } return (lo + hi) / 2; }
  // years to 4:00 PM ET on expiry (YYYY-MM-DD); floor 10 minutes so gamma stays finite near the bell
  function yearsTo(expiry, nowMs) { const [y, mo, d] = expiry.split('-').map(Number);
    // 16:00 ET = 21:00 UTC (EST) or 20:00 UTC (EDT): resolve with Intl
    let guess = Date.UTC(y, mo - 1, d, 21, 0, 0); const hr = +new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', hourCycle: 'h23' }).format(new Date(guess));
    guess -= (hr - 16) * 3600e3; return Math.max(guess - nowMs, 600e3) / (365 * 86400e3); }

  /* rows: [{k, type:'call'|'put', bid, ask, last, oi, vol, iv?, gamma?}]  -> map object */
  function buildMap(rows, spot, T, opts) {
    opts = Object.assign({ weight: 'oi', width: 15 }, opts || {});
    const by = new Map(); let ivSolved = 0, gFeed = 0;
    const ivs = [];
    for (const r of rows) {
      const mid = r.bid > 0 && r.ask > 0 ? (r.bid + r.ask) / 2 : (r.mid > 0 ? r.mid : null);
      let iv = r.iv > 0 ? r.iv : null; if (!iv && mid) { iv = solveIV(spot, r.k, T, mid, r.type === 'call'); if (iv) ivSolved++; }
      let g = r.gamma > 0 ? (gFeed++, r.gamma) : (iv ? bsGamma(spot, r.k, iv, T) : 0);
      const w = opts.weight === 'vol' ? (r.vol || 0) : (r.oi || 0);
      const gex = g * w * 100 * spot * spot * 0.01 * (r.type === 'call' ? 1 : -1);
      const s = by.get(r.k) || { k: r.k, callG: 0, putG: 0, callOI: 0, putOI: 0, callVol: 0, putVol: 0, callIV: null, putIV: null, callMid: null, putMid: null };
      if (r.type === 'call') { s.callG += gex; s.callOI += r.oi || 0; s.callVol += r.vol || 0; s.callIV = iv; s.callMid = mid; }
      else { s.putG += gex; s.putOI += r.oi || 0; s.putVol += r.vol || 0; s.putIV = iv; s.putMid = mid; }
      s._iv = s._iv || {}; s._iv[r.type] = iv; s._w = s._w || {}; s._w[r.type] = w;
      by.set(r.k, s); if (iv) ivs.push({ k: r.k, type: r.type, iv });
    }
    const strikes = [...by.values()].sort((a, b) => a.k - b.k); strikes.forEach(s => s.net = s.callG + s.putG);
    const above = strikes.filter(s => s.k > spot), below = strikes.filter(s => s.k < spot);
    const ceiling = above.length ? above.reduce((a, b) => b.callG > a.callG ? b : a).k : null;   // biggest call gamma above
    const floor = below.length ? below.reduce((a, b) => b.putG < a.putG ? b : a).k : null;       // biggest put gamma below
    // net dealer gamma vs price: re-price every contract's gamma at hypothetical spots
    const curve = []; const lo = spot * 0.97, hi = spot * 1.03, N = 61;
    for (let i = 0; i < N; i++) { const S2 = lo + (hi - lo) * i / (N - 1); let tot = 0;
      for (const s of strikes) for (const typ of ['call', 'put']) { const iv = s._iv[typ], w = s._w[typ]; if (!iv || !w) continue;
        tot += bsGamma(S2, s.k, iv, T) * w * 100 * S2 * S2 * 0.01 * (typ === 'call' ? 1 : -1); }
      curve.push({ s: S2, g: tot }); }
    let flip = null; // zero crossing nearest to spot
    for (let i = 1; i < curve.length; i++) { const a = curve[i - 1], b = curve[i]; if ((a.g < 0) !== (b.g < 0)) { const x = a.s + (b.s - a.s) * (-a.g) / (b.g - a.g); if (flip === null || Math.abs(x - spot) < Math.abs(flip - spot)) flip = x; } }
    // max pain
    let maxPain = null, best = Infinity;
    for (const c of strikes) { let pain = 0; for (const s of strikes) pain += s.callOI * Math.max(0, c.k - s.k) + s.putOI * Math.max(0, s.k - c.k); if (pain < best) { best = pain; maxPain = c.k; } }
    // expected move: ATM straddle
    const atm = strikes.length ? strikes.reduce((a, b) => Math.abs(b.k - spot) < Math.abs(a.k - spot) ? b : a) : null;
    const em = atm && atm.callMid && atm.putMid ? atm.callMid + atm.putMid : null;
    // gold magnet: |GEX|-weighted center of the big strikes (>= 35% of the largest |net|)
    const mx = Math.max(0, ...strikes.map(s => Math.abs(s.net))); const big = strikes.filter(s => Math.abs(s.net) >= 0.35 * mx);
    const magnet = big.length ? big.reduce((a, s) => a + s.k * Math.abs(s.net), 0) / big.reduce((a, s) => a + Math.abs(s.net), 0) : null;
    const totalNet = strikes.reduce((a, s) => a + s.net, 0);
    const atmIV = atm ? ((atm.callIV || 0) + (atm.putIV || 0)) / ((atm.callIV ? 1 : 0) + (atm.putIV ? 1 : 0) || 1) : null;
    return { strikes, ceiling, floor, flip, maxPain, em, atmK: atm && atm.k, atmIV, magnet, totalNet, curve, regime: flip == null ? (totalNet >= 0 ? 'long' : 'short') : (spot >= flip ? 'long' : 'short'),
      ivSolved, gFeed, spot, T, weight: opts.weight };
  }
  const api = { ncdf, bsPrice, bsGamma, solveIV, yearsTo, buildMap };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.GFGamma = api;
})(typeof self !== 'undefined' ? self : this);
