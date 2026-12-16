// Logged-only readings at each mark, for the nightly review. Never used to trade (yet).
//   chart:  pane background (agreement shading) + trend color + over/under the trend line (EMA13) + Vix Fix (fear F / greed G)
//           + Clean VF (the user's ATR Vix Fix, cleanvf.js) on SPY, the call chart and the put chart; TTM squeeze + momentum on SPY
//   market: GEX (gex_logger.py, run in the background every 5 min), call vs put flow near the money (last 5 / 15 min), VIX, VIX1D
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { coreT } = require("../marks");
const { loadCore } = require("../core");
const CVF = require("../cleanvf");

const L = loadCore();
const r2 = (x) => (x == null || !isFinite(x) ? null : Math.round(x * 100) / 100);
const todOf = (t) => (((t % 86400) + 86400) % 86400) / 60 - 570;

function rowsOf(bars, isOpt) {
  const B = bars.filter((b) => !isOpt || +b.volume > 0).map((b) => ({ timestamp: b.timestamp, open: String(b.open), high: String(b.high), low: String(b.low), close: String(b.close), volume: isOpt ? "1" : String(b.volume) }));
  const p = L.parseBars(JSON.stringify({ regularMarket: { bars: B } }));
  return L.compute(L.cleanPrints((p || []).filter((x) => !x.live && !x.fill)));
}
// one chart at time ts: background, trend color, over/under the trend line, Vix Fix fear/greed, Clean VF lines
function chartAt(bars, ts, isOpt, d) {
  if (!bars || !bars.length) return null;
  const rows = rowsOf(bars, isOpt), r = rows.find((x) => x.t === ts) || rows.filter((x) => x.t <= ts).pop();
  if (!r) return null;
  const n = todOf(ts) + 1;
  const by = new Map(bars.filter((b) => !isOpt || +b.volume > 0).map((b) => [todOf(coreT(b)), b]));
  const O = [], H = [], Lo = [], C = []; let last = null;
  for (let i = 0; i < n; i++) { const b = by.get(i); if (b) { last = +b.close; O.push(+b.open); H.push(+b.high); Lo.push(+b.low); C.push(+b.close); } else { O.push(last); H.push(last); Lo.push(last); C.push(last); } }
  const f = C.findIndex((v) => v != null);
  let cvf = null;
  if (f >= 0) { for (let i = 0; i < f; i++) O[i] = H[i] = Lo[i] = C[i] = C[f]; const v = CVF.cvf(O, H, Lo, C), i = n - 1; cvf = { fear: r2(v.fL[i]), greed: r2(v.gL[i]), fearStretched: r2(v.fT[i]), greedStretched: r2(v.gT[i]) }; }
  return {
    bg: d * (r.ag || 0), trend: d * (r.col || 0) > 0 ? "your way" : d * (r.col || 0) < 0 ? "against" : "none",
    over_trend_line: r.c > r.ef ? 1 : 0, vf_fear: r2(r.F), vf_greed: r2(r.G), cvf, ttm_squeeze: r.sq === 2 ? "on" : r.sq === 1 ? "fired" : "off", ttm_mom: r2(r.m),
  };
}

// ATR / 9 EMA at time ts (Dec 16, log-only, user: "atr ... option chart 9 ema"): ATR(14) as % of price, close vs its 9 EMA (%),
// the 9 EMA's slope over 3 bars (%), and this bar's ATR vs the day's average ATR so far. Option bars: traded minutes only.
function techAt(bars, ts, isOpt) {
  if (!bars || !bars.length) return null;
  const B = bars.filter((b) => coreT(b) <= ts && (!isOpt || +b.volume > 0)).map((b) => [+b.open, +b.high, +b.low, +b.close]);
  if (B.length < 15) return null;
  const tr = B.map((b, i) => { const pc = i ? B[i - 1][3] : b[0]; return Math.max(b[1] - b[2], Math.abs(b[1] - pc), Math.abs(b[2] - pc)); });
  const atr = tr.map((_, i) => { const w = tr.slice(Math.max(0, i - 13), i + 1); return w.reduce((a, x) => a + x, 0) / w.length; });
  const k = 2 / 10; let e = null; const ema = B.map((b) => (e = e == null ? b[3] : b[3] * k + e * (1 - k)));
  const n = B.length - 1, c = B[n][3], dayAtr = atr.reduce((a, x) => a + x, 0) / atr.length;
  return { atr_pct: r2((atr[n] / c) * 100), ema9_dist_pct: r2((c / ema[n] - 1) * 100), ema9_slope_pct: r2((ema[n] / ema[n - 3] - 1) * 100), atr_vs_day: r2(atr[n] / dayAtr) };
}
// Williams Vix Fix on VIX (or VIX1D) itself: (highest close of 22 bars - this low) / that highest * 100, plus the 15-min change
function wvfOf(bars) {
  if (!bars || bars.length < 22) return { wvf: null, chg15: null };
  const n = bars.length - 1, hi = Math.max(...bars.slice(n - 21).map((b) => +b.close));
  return { wvf: r2(((hi - +bars[n].low) / hi) * 100), chg15: bars.length > 15 ? r2(+bars[n].close - +bars[n - 15].close) : null };
}

function chartExtras(day, m, spyBars, paneOpt, optBars) {
  const d = m.s === "C" ? 1 : -1;
  const close = (() => { const b = spyBars.filter((x) => coreT(x) <= m.ts).pop(); return b ? +b.close : m.px; })();
  const und = m.sym && m.sym.length > 15 ? m.sym.slice(0, -15) : "SPY"; // Dec 3: the QQQ bot's pane extras looked up SPY contracts
  const osi = (cp, K) => und + day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10) + cp + String(K * 1000).padStart(8, "0");
  const cs = osi("C", Math.floor(close) + 1), ps = osi("P", Math.ceil(close) - 1);
  const get = (s) => (paneOpt && paneOpt[s]) || optBars(s);
  const spy = chartAt(spyBars, m.ts, false, d);
  let tech = null;
  try { const o = techAt(get(m.sym), m.ts, true) || {}, u = techAt(spyBars, m.ts, false) || {}; tech = { opt_atr_pct: o.atr_pct, opt_ema9_dist_pct: o.ema9_dist_pct, opt_ema9_slope_pct: o.ema9_slope_pct, und_atr_vs_day: u.atr_vs_day }; } catch { tech = null; }
  return { spy, call: chartAt(get(cs), m.ts, true, d), put: chartAt(get(ps), m.ts, true, d), option_over_trend_line: (chartAt(get(m.sym), m.ts, true, d) || {}).over_trend_line ?? null, tech };
}

// ---------- GEX: the repo's gex_logger.py (Alpaca), run in the background at most every 5 minutes ----------
class Gex {
  constructor(log) { this.dir = path.join(require("os").tmpdir(), "vibe-gex"); this.lastRun = 0; this.running = false; this.log = log; this.ok = !!(process.env.ALPACA_KEY && process.env.ALPACA_SECRET); }
  tick() {
    if (!this.ok || this.running || Date.now() - this.lastRun < 5 * 60000) return;
    this.running = true; this.lastRun = Date.now();
    const py = process.env.GEX_PYTHON || "python3", script = path.join(__dirname, "..", "..", "gex_logger.py");
    const p = spawn(py, [script, "--out", this.dir], { stdio: "ignore", env: process.env });
    p.on("exit", () => { this.running = false; });
    p.on("error", (e) => { this.running = false; this.ok = false; this.log("gex_off", { why: String(e.message).slice(0, 120) }); });
  }
  levels(spot) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(this.dir, "last_run.json"), "utf8"));
      const r = (j.level_rows || []).filter((x) => x.ticker === "SPY").pop();
      if (!r) return null;
      const dist = (x) => (x == null ? null : r2(x - spot));
      return { at: r.timestamp_et, net_gamma: r.net_gex_all == null ? null : r.net_gex_all >= 0 ? "positive" : "negative", net_gex: r.net_gex_all, zero_gamma: r.gamma_flip_all, call_wall: r.call_wall_all, put_wall: r.put_wall_all,
        to_zero_gamma: dist(r.gamma_flip_all), to_call_wall: dist(r.call_wall_all), to_put_wall: dist(r.put_wall_all) };
    } catch { return null; }
  }
}

// ---------- flow near the money + VIX / VIX1D (Public), once per minute at most ----------
async function marketExtras(api, day, spot, B, closedOnly, nowReal, cache, sym = "SPY") {
  if (cache.B === B) return cache.v;
  const osi = (cp, K) => sym + day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10) + cp + String(K * 1000).padStart(8, "0");
  const K0 = Math.round(spot), out = { flow: null, vix: null, vix1d: null };
  try {
    const tot = { call: { v5: 0, v15: 0, p5: 0, p15: 0 }, put: { v5: 0, v15: 0, p5: 0, p15: 0 } };
    const legs = []; for (let K = K0 - 2; K <= K0 + 2; K++) for (const [cp, side] of [["C", "call"], ["P", "put"]]) legs.push([cp, side, K]);
    const got = await Promise.all(legs.map(([cp, , K]) => api.bars(osi(cp, K), "OPTION"))); // all at once (Dec 3: was one by one)
    for (let n = 0; n < legs.length; n++) {
      const side = legs[n][1], bars = closedOnly(got[n], nowReal);
      for (const b of bars) {
        const age = B - todOf(coreT(b)), v = +b.volume || 0, prem = v * +b.close * 100;
        if (age >= 0 && age < 15) { tot[side].v15 += v; tot[side].p15 += prem; if (age < 5) { tot[side].v5 += v; tot[side].p5 += prem; } }
      }
    }
    for (const s of ["call", "put"]) for (const k of ["p5", "p15"]) tot[s][k] = Math.round(tot[s][k]);
    out.flow = { strikes: `${K0 - 2}-${K0 + 2}`, ...tot, put_call_vol_5: tot.call.v5 ? r2(tot.put.v5 / tot.call.v5) : null, put_call_vol_15: tot.call.v15 ? r2(tot.put.v15 / tot.call.v15) : null };
  } catch (e) { out.flow = { err: String(e.message).slice(0, 80) }; }
  for (const [k, sym] of [["vix", "VIX"], ["vix1d", "VIX1D"]]) {
    try { const b = closedOnly(await api.bars(sym, "INDEX"), nowReal); out[k] = b.length ? +b[b.length - 1].close : null; const w = wvfOf(b); out[k + "_wvf"] = w.wvf; out[k + "_chg15"] = w.chg15; } catch { out[k] = null; }
  }
  cache.B = B; cache.v = out;
  return out;
}

module.exports = { chartExtras, marketExtras, Gex, techAt, wvfOf };
