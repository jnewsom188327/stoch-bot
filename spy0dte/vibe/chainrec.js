// CHAIN RECORDER (Dec 18, user: "Make it happen"). LOG-ONLY: it never places, changes or cancels an order and never feeds a rule.
// Goal: tell a pause-and-go from a real reversal. Each minute it pulls today's 0DTE chain from Public (one call: bid/ask, volume,
// open interest, IV, greeks) and records what the user's GEX dashboard shows:
//   - call and put gamma by strike from today's VOLUME (the right one for 0DTE) and from open interest
//   - net GEX, gamma flip, ceiling (biggest call gamma above spot), floor (biggest put gamma below spot), biggest net strike above / below
//   - expected move (ATM straddle), max pain (open interest)
//   - skew: put IV minus call IV on the pane pair (1 OTM each side) and at 25 delta
// Files: <bot dir>/chain/<day>.csv (one row per minute) and <bot dir>/chain/<day>_strikes.csv.gz (every strike within +-15 of spot, every minute).
// Each mark gets the latest snapshot stamped on it (marks_log.csv, ch_* columns) with 5 and 15 minute changes.
// GEX in $ per 1% move: gamma x contracts x 100 x spot^2 x 0.01; dealers long calls, short puts (calls +, puts -), like gex_logger.py.
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
// The user's dashboard math (jacques-gamma, v20261215f, js/gamma.js copied byte for byte, sha256 27031fde8e10204e...):
// levels below are the dashboard's own buildMap() on the same Public chain, so the bot sees the dashboard's numbers.
const GF = require("./gfgamma");
const DASH_W = 30; // the dashboard pulls SPY strikes within step x max(gr, 25) x 1.2 = 30 of spot and builds the levels from all of them

const WIN = 15; // strikes within +-15 points of spot are recorded and used for ceiling / floor
const num = (x) => { const v = parseFloat(x); return isFinite(v) ? v : null; };
const r2 = (x) => (x == null || !isFinite(x) ? "" : Math.round(x * 100) / 100);
const r4 = (x) => (x == null || !isFinite(x) ? "" : Math.round(x * 10000) / 10000);
const big = (x) => (x == null || !isFinite(x) ? "" : Math.round(x / 1e5) / 10); // $ -> $M, 1 decimal

// Black-Scholes fallback when Public leaves a greek out
const ncdf = (x) => { const t = 1 / (1 + 0.2316419 * Math.abs(x)), d = 0.3989423 * Math.exp(-x * x / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return x > 0 ? 1 - p : p; };
const npdf = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
function bs(S, K, T, v, call) { const sd = v * Math.sqrt(T), d1 = (Math.log(S / K) + 0.5 * v * v * T) / sd, d2 = d1 - sd; return { px: call ? S * ncdf(d1) - K * ncdf(d2) : K * ncdf(-d2) - S * ncdf(-d1), delta: call ? ncdf(d1) : ncdf(d1) - 1, gamma: npdf(d1) / (S * sd) }; }
function ivFrom(S, K, T, px, call) { if (!(px > 0) || !(T > 0)) return null; let lo = 0.01, hi = 5; for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (bs(S, K, T, m, call).px > px) hi = m; else lo = m; } return (lo + hi) / 2; }
function yearsLeft(day) { const close = Date.parse(`${day}T16:00:00-05:00`); return Math.max(5 * 60e3, close - Date.now()) / (365 * 864e5); } // floor 5 min so gamma stays finite

// LOG-ONLY estimate of who was hitting: the premium added since the last snapshot, split by where the latest trade printed
// against the quote. Above the mid = bought, below = sold, at the mid or no quote = unsplit. One print stands for the whole minute.
function sideSplit(now, prev, spot, width) {
  let buy = 0, sell = 0, unsplit = 0;
  for (const l of now.values()) {
    if (Math.abs(l.K - spot) > width) continue;
    const o = prev && prev.get(l.K), dv = o ? l.vol - o.vol : 0;
    if (!(dv > 0 && l.mid > 0)) continue;
    const $ = dv * l.mid * 100;
    const quoted = l.bid != null && l.ask != null && l.ask >= l.bid && l.last != null;
    const d = quoted ? l.last - (l.bid + l.ask) / 2 : 0;
    if (d > 1e-9) buy += $; else if (d < -1e-9) sell += $; else unsplit += $;
  }
  return { buy, sell, unsplit };
}

// one side of the chain -> Map strike -> leg
function legs(list) {
  const out = new Map();
  for (const q of list || []) {
    if (!q || (q.outcome && q.outcome !== "SUCCESS")) continue;
    const sym = q.instrument && q.instrument.symbol; if (!sym) continue;
    const d = q.optionDetails || {}, g = d.greeks || q.greeks || {};
    const K = num(d.strikePrice) ?? (sym.length >= 8 ? +sym.slice(-8) / 1000 : null); if (K == null) continue;
    const bid = num(q.bid), ask = num(q.ask);
    out.set(K, { sym, K, bid, ask, mid: num(d.midPrice) ?? (bid != null && ask != null ? (bid + ask) / 2 : num(q.last)), last: num(q.last), vol: num(q.volume) || 0, oi: num(q.openInterest) || 0,
      iv: num(g.impliedVolatility), delta: num(g.delta), gamma: num(g.gamma), theta: num(g.theta), vega: num(g.vega) });
  }
  return out;
}

class ChainRec {
  constructor({ api, sym, day, dir, log }) {
    this.api = api; this.sym = sym; this.day = day; this.log = log || (() => {});
    this.dir = path.join(dir, "chain"); this.F = path.join(this.dir, `${day}.csv`); this.FS = path.join(this.dir, `${day}_strikes.csv`);
    this.hist = []; this.busy = null; this.fails = 0; this.off = false; this.lastMin = -1; this.greekPath = true;
  }

  // called every minute by the bot; never awaited by the order path, never throws
  tick(B, spot) {
    if (this.off || this.busy || B === this.lastMin || !(spot > 0)) return;
    this.lastMin = B;
    this.busy = this.snap(B, spot).catch((e) => {
      this.fails++; if (this.fails <= 3 || this.fails % 30 === 0) this.log("chainrec_err", { n: this.fails, err: String((e && e.message) || e).slice(0, 160) });
      if (this.fails >= 20 && !this.hist.length) { this.off = true; this.log("chainrec_off", { note: "20 failures and no snapshot: recorder off for today (trading unaffected)" }); }
    }).finally(() => { this.busy = null; });
  }
  // the mark stamping waits a little for this minute's snapshot (bounded)
  async wait(ms = 4000) { if (this.busy) await Promise.race([this.busy, new Promise((r) => setTimeout(r, ms))]); }

  async chain() {
    const a = this.api; if (!a.accountId) await a.auth();
    const r = await a.req("POST", `/userapigateway/marketdata/${a.accountId}/option-chain`, { instrument: { symbol: this.sym, type: "EQUITY" }, expirationDate: this.day });
    return { C: legs(r && r.calls), P: legs(r && r.puts) };
  }
  // Public's REST chain may leave greeks out: fetch them for the window, else work them out from the mid
  async fillGreeks(C, P, spot) {
    const need = [...C.values(), ...P.values()].filter((l) => Math.abs(l.K - spot) <= WIN && (l.gamma == null || l.iv == null));
    if (!need.length) return "public";
    if (this.greekPath) {
      try {
        const a = this.api, G = {};
        for (let i = 0; i < need.length; i += 100) {
          const q = need.slice(i, i + 100).map((l) => encodeURIComponent(l.sym)).join(",");
          const r = await a.req("GET", `/userapigateway/option-details/${a.accountId}/greeks?osiSymbols=${q}`);
          for (const x of (r && r.greeks) || []) G[x.symbol || (x.instrument && x.instrument.symbol)] = x.greeks || x;
        }
        for (const l of need) { const g = G[l.sym]; if (g) { l.iv = num(g.impliedVolatility) ?? l.iv; l.delta = num(g.delta) ?? l.delta; l.gamma = num(g.gamma) ?? l.gamma; l.theta = num(g.theta) ?? l.theta; l.vega = num(g.vega) ?? l.vega; } }
      } catch (e) { this.greekPath = false; this.log("chainrec_greeks_off", { err: String(e.message || e).slice(0, 120), note: "using Black-Scholes from the mid instead" }); }
    }
    const T = yearsLeft(this.day); let n = 0;
    for (const [M, call] of [[C, true], [P, false]]) for (const l of M.values()) {
      if (Math.abs(l.K - spot) > WIN || (l.gamma != null && l.iv != null)) continue;
      const iv = l.iv ?? ivFrom(spot, l.K, T, l.mid, call); if (iv == null) continue;
      const b = bs(spot, l.K, T, iv, call); l.iv = iv; if (l.gamma == null) l.gamma = b.gamma; if (l.delta == null) l.delta = b.delta; n++;
    }
    return n ? "bs" : "public";
  }

  async snap(B, spot) {
    const t0 = Date.now(), { C, P } = await this.chain();
    if (!C.size && !P.size) throw new Error("empty chain");
    const src = await this.fillGreeks(C, P, spot);
    const k1 = spot * spot * 0.01 * 100;
    const strikes = [...new Set([...C.keys(), ...P.keys()])].sort((a, b) => a - b);
    const per = strikes.map((K) => { const c = C.get(K) || {}, p = P.get(K) || {}, cg = c.gamma || 0, pg = p.gamma || 0;
      return { K, c, p, cv: cg * c.vol * k1 || 0, pv: -(pg * p.vol * k1) || 0, co: cg * c.oi * k1 || 0, po: -(pg * p.oi * k1) || 0 }; });
    const sum = (f) => per.reduce((s, x) => s + f(x), 0);
    const net_vol = sum((x) => x.cv + x.pv), net_oi = sum((x) => x.co + x.po);
    const win = per.filter((x) => Math.abs(x.K - spot) <= WIN);
    const maxBy = (arr, f) => arr.reduce((m, x) => (m == null || f(x) > f(m) ? x : m), null);
    // like the dashboard: ceiling = biggest call gamma at or above spot, floor = biggest put gamma at or below spot
    const up = win.filter((x) => x.K >= spot), dn = win.filter((x) => x.K <= spot);
    const ceil = maxBy(up, (x) => x.cv), floor = maxBy(dn, (x) => -x.pv);
    const ceilOi = maxBy(up, (x) => x.co), floorOi = maxBy(dn, (x) => -x.po);
    const above = maxBy(win.filter((x) => x.K > spot), (x) => Math.abs(x.cv + x.pv)), below = maxBy(win.filter((x) => x.K < spot), (x) => Math.abs(x.cv + x.pv));
    // flip: where cumulative net gamma (low strike up) crosses zero, the crossing nearest spot
    let cum = 0, flip = null;
    for (let i = 0; i < per.length; i++) { const prev = cum; cum += per[i].cv + per[i].pv; if (i && (prev < 0) !== (cum < 0)) { const K = per[i].K; if (flip == null || Math.abs(K - spot) < Math.abs(flip - spot)) flip = K; } }
    // THE DASHBOARD'S LEVELS (js/gamma.js buildMap, weight = today's volume, as the user has it set; OI version kept too)
    const T = GF.yearsTo(this.day, Date.now()), rowsD = [];
    for (const [M, type] of [[C, "call"], [P, "put"]]) for (const l of M.values()) if (Math.abs(l.K - spot) <= DASH_W) rowsD.push({ k: l.K, type, bid: l.bid || 0, ask: l.ask || 0, last: l.last, mid: l.mid, oi: l.oi, vol: l.vol, iv: l.iv, gamma: l.gamma });
    const dv = GF.buildMap(rowsD, spot, T, { weight: "vol" }), doi = GF.buildMap(rowsD, spot, T, { weight: "oi" });
    // expected move: ATM straddle
    const atm = strikes.reduce((m, K) => (m == null || Math.abs(K - spot) < Math.abs(m - spot) ? K : m), null);
    const em = atm != null && C.get(atm) && P.get(atm) && C.get(atm).mid != null && P.get(atm).mid != null ? C.get(atm).mid + P.get(atm).mid : null;
    // max pain (open interest)
    let mp = null, mpv = Infinity;
    for (const S of strikes) { let v = 0; for (const x of per) v += (x.c.oi || 0) * Math.max(0, S - x.K) + (x.p.oi || 0) * Math.max(0, x.K - S); if (v < mpv) { mpv = v; mp = S; } }
    // skew: the pane pair (call floor+1, put ceil-1) and 25 delta
    const pc = C.get(Math.floor(spot) + 1), pp = P.get(Math.ceil(spot) - 1);
    const skew_pane = pc && pp && pc.iv != null && pp.iv != null ? pp.iv - pc.iv : null;
    const near = (M, d) => [...M.values()].filter((l) => l.delta != null && l.iv != null).reduce((m, l) => (m == null || Math.abs(l.delta - d) < Math.abs(m.delta - d) ? l : m), null);
    const c25 = near(C, 0.25), p25 = near(P, -0.25), skew_25d = c25 && p25 ? p25.iv - c25.iv : null;
    const cvol = sum((x) => x.c.vol || 0), pvol = sum((x) => x.p.vol || 0);
    // premium bought since the last snapshot (volume added x mid x 100), per side: the dashboard's "premium flow"
    const prev = this.hist.length ? this.hist[this.hist.length - 1] : null;
    const added = (M, P0) => { let t = 0; for (const l of M.values()) { if (Math.abs(l.K - spot) > DASH_W) continue; const o = P0 && P0.get(l.K); const dv = o ? l.vol - o.vol : 0; if (dv > 0 && l.mid > 0) t += dv * l.mid * 100; } return t; };
    const cprem = prev && prev.legs ? added(C, prev.legs.C) : null, pprem = prev && prev.legs ? added(P, prev.legs.P) : null;
    const cs = prev && prev.legs ? sideSplit(C, prev.legs.C, spot, DASH_W) : null, ps = prev && prev.legs ? sideSplit(P, prev.legs.P, spot, DASH_W) : null;
    const hm = (() => { const m = 570 + B; return `${Math.floor(m / 60)}:${String(m % 60).padStart(2, "0")}`; })();
    const s = { B, hm, at: Date.now(), spot, src, ms: Date.now() - t0, net_vol: dv.totalNet, net_oi: doi.totalNet, flip: dv.flip, ceil: dv.ceiling, ceil_gex: ceil && ceil.cv, floor: dv.floor, floor_gex: floor && floor.pv,
      ceil_oi: doi.ceiling, floor_oi: doi.floor, big_above: above && above.K, big_below: below && below.K, atm: dv.atmK, em: dv.em, max_pain: dv.maxPain, skew_pane, skew_25d,
      magnet: dv.magnet, regime: dv.regime, flip_oi: doi.flip, magnet_oi: doi.magnet, atm_iv: dv.atmIV,
      mine: { flip, ceil: ceil && ceil.K, floor: floor && floor.K, em, max_pain: mp, atm }, // the recorder's own first version, for comparison
      cvol, pvol, cprem, pprem, cs, ps, legs: { C, P } };
    this.hist.push(s); if (this.hist.length > 40) this.hist.shift();
    for (const h of this.hist.slice(0, -16)) h.legs = null; // keep contract detail only for the last 16 minutes
    this.write(s, win);
  }

  write(s, win) {
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const H = ["day", "time", "spot", "net_gex_vol_m", "net_gex_oi_m", "regime", "flip", "ceiling", "ceiling_gex_m", "floor", "floor_gex_m", "ceiling_oi", "floor_oi", "big_above", "big_below",
        "to_ceiling", "to_floor", "atm", "exp_move", "max_pain", "skew_pane", "skew_25d", "call_vol", "put_vol", "greeks", "ms", "call_prem_1m", "put_prem_1m", "magnet", "flip_oi", "magnet_oi", "atm_iv", "call_buy_1m", "call_sell_1m", "call_unsplit_1m", "put_buy_1m", "put_sell_1m", "put_unsplit_1m"];
      const sp = (x) => (x ? [Math.round(x.buy), Math.round(x.sell), Math.round(x.unsplit)] : ["", "", ""]);
      const row = [this.day, s.hm, r2(s.spot), big(s.net_vol), big(s.net_oi), s.regime, r2(s.flip), s.ceil ?? "", big(s.ceil_gex), s.floor ?? "", big(s.floor_gex), s.ceil_oi ?? "", s.floor_oi ?? "",
        s.big_above ?? "", s.big_below ?? "", s.ceil != null ? r2(s.ceil - s.spot) : "", s.floor != null ? r2(s.floor - s.spot) : "", s.atm ?? "", r2(s.em), s.max_pain ?? "", r4(s.skew_pane), r4(s.skew_25d), s.cvol, s.pvol, s.src, s.ms, s.cprem == null ? "" : Math.round(s.cprem), s.pprem == null ? "" : Math.round(s.pprem), r2(s.magnet), r2(s.flip_oi), r2(s.magnet_oi), r4(s.atm_iv), ...sp(s.cs), ...sp(s.ps)];
      fs.appendFileSync(this.F, (fs.existsSync(this.F) ? "" : H.join(",") + "\n") + row.join(",") + "\n");
      const HS = ["time", "spot", "strike", "c_bid", "c_ask", "c_iv", "c_delta", "c_gamma", "c_vol", "c_oi", "p_bid", "p_ask", "p_iv", "p_delta", "p_gamma", "p_vol", "p_oi", "call_gex_vol_m", "put_gex_vol_m", "c_last", "p_last"];
      const L = win.map((x) => [s.hm, r2(s.spot), x.K, x.c.bid ?? "", x.c.ask ?? "", r4(x.c.iv), r4(x.c.delta), r4(x.c.gamma), x.c.vol ?? "", x.c.oi ?? "", x.p.bid ?? "", x.p.ask ?? "", r4(x.p.iv), r4(x.p.delta), r4(x.p.gamma), x.p.vol ?? "", x.p.oi ?? "", big(x.cv), big(x.pv), x.c.last ?? "", x.p.last ?? ""].join(","));
      fs.appendFileSync(this.FS, (fs.existsSync(this.FS) ? "" : HS.join(",") + "\n") + L.join("\n") + "\n");
    } catch (e) { this.log("chainrec_write_err", { err: String(e.message || e).slice(0, 120) }); }
  }

  // the values stamped on a mark: latest snapshot + changes over 5 / 15 minutes + the mark's own contract
  stamp(sym, side) {
    const s = this.hist[this.hist.length - 1]; if (!s) return null;
    const ago = (m) => { const want = s.B - m; let best = null; for (const h of this.hist) if (h.B <= want && (!best || h.B > best.B)) best = h; return best; };
    const a5 = ago(5), a15 = ago(15), d = (h, k) => (h && s[k] != null && h[k] != null ? s[k] - h[k] : null);
    const legOf = (h) => { if (!h || !h.legs || !sym) return null; for (const M of [h.legs.C, h.legs.P]) for (const l of M.values()) if (l.sym === sym) return l; return null; };
    const L = legOf(s), L5 = legOf(a5), up = side === "call";
    return { age_s: Math.round((Date.now() - s.at) / 1000), regime: s.regime, magnet: r2(s.magnet), to_magnet: s.magnet != null ? r2(s.magnet - s.spot) : null, net_gex_vol_m: big(s.net_vol), net_gex_oi_m: big(s.net_oi), net_gex_chg5_m: big(d(a5, "net_vol")),
      flip: r2(s.flip), ceiling: s.ceil, floor: s.floor, to_ceiling: s.ceil != null ? r2(s.ceil - s.spot) : null, to_floor: s.floor != null ? r2(s.floor - s.spot) : null,
      room: up ? (s.big_above != null ? r2(s.big_above - s.spot) : null) : (s.big_below != null ? r2(s.spot - s.big_below) : null),
      exp_move: r2(s.em), max_pain: s.max_pain, skew_pane: r4(s.skew_pane), skew_chg5: r4(d(a5, "skew_pane")), skew_chg15: r4(d(a15, "skew_pane")), skew_25d: r4(s.skew_25d),
      iv: L ? r4(L.iv) : null, iv_chg5: L && L5 && L.iv != null && L5.iv != null ? r4(L.iv - L5.iv) : null, delta: L ? r4(L.delta) : null, gamma: L ? r4(L.gamma) : null, theta: L ? r4(L.theta) : null, vega: L ? r4(L.vega) : null };
  }

  // for the bias gate: latest flip, premium bought over the last `win` minutes, 25-delta skew change over `win` minutes
  view(win = 15) {
    const s = this.hist[this.hist.length - 1]; if (!s || Date.now() - s.at > 3 * 60e3) return null; // stale: no view
    const span = this.hist.filter((h) => h.B > s.B - win && h.cprem != null);
    const old = this.hist.filter((h) => h.B <= s.B - win).pop();
    return { spot: s.spot, regime: s.regime, magnet: s.magnet, floor: s.floor, ceiling: s.ceil, flip: s.flip, callPrem: span.length >= Math.min(5, win) ? span.reduce((a, h) => a + h.cprem, 0) : null, putPrem: span.length >= Math.min(5, win) ? span.reduce((a, h) => a + h.pprem, 0) : null,
      skewChg: old && old.skew_25d != null && s.skew_25d != null ? s.skew_25d - old.skew_25d : null };
  }

  // end of run: gzip the per-strike file
  async finish() {
    try { await this.wait(8000); if (fs.existsSync(this.FS)) { fs.writeFileSync(this.FS + ".gz", zlib.gzipSync(fs.readFileSync(this.FS))); fs.unlinkSync(this.FS); }
      this.log("chainrec_done", { minutes: fs.existsSync(this.F) ? fs.readFileSync(this.F, "utf8").split("\n").length - 2 : 0, fails: this.fails, greeks: this.greekPath ? "public" : "black-scholes" }); }
    catch (e) { this.log("chainrec_write_err", { err: String(e.message || e).slice(0, 120) }); }
  }
}

module.exports = { ChainRec, legs, bs, ivFrom, sideSplit };
