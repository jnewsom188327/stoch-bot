// FLOW SCALPER (Dec 8, user: "be like water... buy into weakness, sell into the little strength... throw a lot of things at it,
// tons of trades, figure out how not to get wrecked... if it pops big, act as a ratchet, don't let it go red, let it ride").
// PAPER ONLY. Never places an order. Same code runs live (flow/shadow.js) and on saved bars (flow/replay.js).
//
// Every minute, on each side's 1-OTM contract (the same call/put charts the bot already watches), every variant asks:
//   1. A decent drop?   The option fell from its recent high by >= k x its own average bar range (ATR, last 10 bars), and >= 6%,
//                       within the last 8 bars. The day sets the size: calm day = small drop counts, wild day = needs a big one.
//   2. Where it came from: the drop's low is fresh (last 2 bars) and it hasn't already bounced back a third of the drop.
//   3. The buy (trigger):  dip   = buy the weakness: a red bar that made the low (no stall, your way)
//                          green = the stall: a green close above the last close, low still fresh
//                          hl    = a higher low: the bar after the low holds above it and closes up
//   4. Trend veto (optional): skip when the bars before the drop topped out a full drop-size higher (stair-stepping down = no pop coming).
//   5. Sell into the little strength: target = f of the drop back (f 40% or 60%), at least +3%. Stop: 1 ATR under the drop low,
//      never worse than -15%. 10 minutes max.
//   6. Ratchet ride (optional): if a bar CLOSES at/over the target (a real pop, not a wick), don't sell: lock the stop at +1/2 the
//      gain (never red), trail half the best gain, ride while it makes new highs (3 min without one = out, 10 min cap).
//   7. Scale in once (optional): if it falls another ATR under the entry and the trigger prints again, add 1; target/stop reset to
//      the new low.
// Fills (conservative): buy = the signal bar's close + $0.01. Target = a limit at the target. Stop = stop - $0.01 (or the bar's open
// if it gapped through). Inside a minute the stop is checked before the target.

const ATR_N = 10, LOOKBACK = 8, MIN_DROP = 0.06, MAX_HOLD = 10, RIDE_IDLE = 3, RIDE_CAP = 10, MAX_LOSS = 0.15, MIN_TGT = 0.03;
const FROM_TOD = 5, UNTIL_TOD = 330, FLAT_TOD = 380; // entries 9:35 AM - 3:00 PM, everything out 3:50 PM
const r2 = (x) => Math.round(x * 100) / 100;

function buildVariants() {
  const out = [];
  for (const trig of ["dip", "green", "hl"]) for (const k of [1.5, 2, 3]) for (const f of [0.4, 0.6])
    for (const ride of [0, 1]) for (const veto of [0, 1]) for (const add of [0, 1])
      out.push({ id: `${trig} k${k} f${f * 100}${ride ? " ride" : ""}${veto ? " veto" : ""}${add ? " add" : ""}`, trig, k, f, ride, veto, add });
  return out;
}

const atrPct = (B, j) => { let s = 0, n = 0; for (let i = Math.max(0, j - ATR_N + 1); i <= j; i++) { s += (B[i].h - B[i].l) / Math.max(B[i].c, 0.01); n++; } return n ? s / n : 0; };

// the drop ending at bar j (only bars after `after` tod count): { H, L, iH, iL, drop, atr }
function dropAt(B, j, after) {
  if (j < ATR_N) return null;
  let i0 = Math.max(0, j - LOOKBACK); while (i0 < j && B[i0].tod <= after) i0++;
  let iH = i0; for (let i = i0; i <= j; i++) if (B[i].h > B[iH].h) iH = i;
  let iL = iH; for (let i = iH; i <= j; i++) if (B[i].l < B[iL].l) iL = i;
  const H = B[iH].h, L = B[iL].l;
  return { H, L, iH, iL, drop: H > 0 ? (H - L) / H : 0, atr: atrPct(B, j) };
}

function signal(B, j, v, after) {
  const d = dropAt(B, j, after); if (!d) return null;
  const b = B[j], p = B[j - 1];
  if (d.drop < Math.max(MIN_DROP, v.k * d.atr)) return null;
  if (d.iL < j - 2) return null;                            // the low must be fresh
  if (b.c - d.L > 0.33 * (d.H - d.L)) return null;          // already bounced: too late
  let ok = false;
  if (v.trig === "dip") ok = d.iL === j && b.c < b.o;
  else if (v.trig === "green") ok = b.c > b.o && b.c > p.c && d.iL >= j - 1;
  else if (v.trig === "hl") ok = d.iL === j - 1 && b.l > p.l && b.c > p.c;
  if (!ok) return null;
  if (v.veto) { // where it came from: the 10 bars before the drop's high topped out a full drop higher = stair-stepping down
    let pre = 0; for (let i = Math.max(0, d.iH - 10); i < d.iH; i++) pre = Math.max(pre, B[i].h);
    if (pre > d.H + (d.H - d.L)) return null;
  }
  return d;
}

class FlowEngine {
  // log(event, data); variants default = all
  constructor({ variants = buildVariants(), log = () => {} } = {}) {
    this.V = variants; this.log = log;
    this.st = new Map(); for (const v of this.V) for (const s of ["C", "P"]) this.st.set(v.id + s, { pos: null, lastExit: -99 });
    this.trades = [];
  }
  needSyms() { const o = new Set(); for (const x of this.st.values()) if (x.pos) o.add(x.pos.sym); return [...o]; }
  active() { for (const x of this.st.values()) if (x.pos) return true; return false; }

  // T = tod of the minute that just closed. sides = { C: {sym, bars}, P: {sym, bars} } (bars of the side's current 1-OTM
  // contract, closed, sorted, {tod,o,h,l,c}); barsOf(sym) = the same for any held contract
  onMinute(T, sides, barsOf) {
    for (const v of this.V) for (const s of ["C", "P"]) {
      const x = this.st.get(v.id + s);
      if (x.pos) this.manage(v, s, x, T, barsOf(x.pos.sym) || []);
      else if (T >= FROM_TOD && T <= UNTIL_TOD && sides[s] && T > x.lastExit) {
        const B = sides[s].bars, j = B.length - 1;
        if (j < 0 || B[j].tod !== T) continue;
        const d = signal(B, j, v, x.lastExit); if (!d) continue;
        const px = r2(B[j].c + 0.01);
        x.pos = { sym: sides[s].sym, side: s, t0: T, legs: [px], qty: 1, avg: px, H: d.H, L: d.L, atr: d.atr, mode: "normal", added: false };
        this.levels(x.pos);
      }
    }
  }

  levels(p) {
    p.tgt = r2(Math.max(p.avg * (1 + MIN_TGT), p.avg + this.f(p) * (p.H - p.L)));
    // add variants keep room to scale in: -15% stop until the add, then 1 ATR under the new low (never worse than -15% of the average)
    p.stop = p.canAdd && !p.added ? r2(p.avg * (1 - MAX_LOSS)) : r2(Math.max(p.L * (1 - p.atr), p.avg * (1 - MAX_LOSS)));
  }
  f(p) { return p.fv; }

  manage(v, s, x, T, B) {
    const p = x.pos; p.fv = v.f; p.canAdd = !!v.add; if (p.tgt == null || p._lv !== v.id) { p._lv = v.id; this.levels(p); }
    const j = B.findIndex((b) => b.tod === T); const b = j >= 0 ? B[j] : null;
    const out = (px, why) => { this.close(v, s, x, T, Math.max(0.01, r2(px)), why); };
    if (b) {
      if (p.mode === "normal") {
        if (b.l <= p.stop) return out(Math.min(b.o, p.stop) - 0.01, "stop");
        if (b.h >= p.tgt) {
          if (v.ride && b.c >= p.tgt) { p.mode = "ride"; p.best = b.h; p.lock = r2(p.avg + 0.5 * (p.tgt - p.avg)); p.rideT0 = T; p.lastHigh = T; }
          else return out(p.tgt, "target");
        } else if (v.add && !p.added && j > 0 && b.c <= p.avg * (1 - Math.max(p.atr, 0.05)) && b.c > b.o && b.c > B[j - 1].c) {
          // scale in once: it fell another ATR (5%+) under the entry, then a green close (the stall) printed
          let lo = b.l; for (let i = j; i >= 0 && B[i].tod > p.t0; i--) lo = Math.min(lo, B[i].l);
          const px = r2(b.c + 0.01); p.legs.push(px); p.qty = 2; p.avg = (p.legs[0] + px) / 2; p.added = true; p.L = Math.min(p.L, lo); this.levels(p);
        }
      } else { // ride: never red, trail half the best gain, out after 3 min without a new high or 10 min
        if (b.l <= p.lock) return out(Math.min(b.o, p.lock), "ride lock");
        if (b.h > p.best) { p.best = b.h; p.lastHigh = T; }
        p.lock = Math.max(p.lock, r2(p.avg + 0.5 * (p.best - p.avg)));
        if (T - p.lastHigh >= RIDE_IDLE || T - p.rideT0 >= RIDE_CAP) return out(b.c - 0.01, "ride done");
      }
    }
    if (p.mode === "normal" && T - p.t0 >= MAX_HOLD) { const c = b ? b.c : (B.filter((q) => q.tod <= T).pop() || { c: p.avg }).c; return out(c - 0.01, "10 min"); }
    if (T >= FLAT_TOD) { const c = (B.filter((q) => q.tod <= T).pop() || { c: p.avg }).c; return out(c - 0.01, "3:50 flat"); }
  }

  close(v, s, x, T, px, why) {
    const p = x.pos, ret = px / p.avg - 1, pnl = r2((px - p.avg) * 100 * p.qty);
    const t = { v: v.id, side: s, sym: p.sym, t0: p.t0, t1: T, qty: p.qty, avg: r2(p.avg), px, ret: +(ret * 100).toFixed(1), pnl, why, drop: +(100 * (p.H - p.L) / p.H).toFixed(1) };
    this.trades.push(t); x.pos = null; x.lastExit = T;
    this.log("flow_trade", t);
  }

  flatAll(T, barsOf) {
    for (const v of this.V) for (const s of ["C", "P"]) { const x = this.st.get(v.id + s); if (!x.pos) continue; const B = barsOf(x.pos.sym) || []; const c = (B.filter((q) => q.tod <= T).pop() || { c: x.pos.avg }).c; this.close(v, s, x, T, r2(c - 0.01), "bot stopped"); }
  }
}

// stats for a list of trades: wins, Wilson 95% low/high, avg %, $ total, worst, max drawdown ($, in trade order)
function stats(T) {
  const n = T.length, w = T.filter((t) => t.pnl > 0).length, z = 1.96;
  const ph = n ? w / n : 0, den = 1 + z * z / n, mid = (ph + z * z / (2 * n)) / den, half = n ? (z * Math.sqrt(ph * (1 - ph) / n + z * z / (4 * n * n))) / den : 0;
  let eq = 0, peak = 0, dd = 0; for (const t of T) { eq += t.pnl; peak = Math.max(peak, eq); dd = Math.min(dd, eq - peak); }
  const avg = n ? T.reduce((a, t) => a + t.ret, 0) / n : 0;
  const sd = n > 1 ? Math.sqrt(T.reduce((a, t) => a + (t.ret - avg) ** 2, 0) / (n - 1)) : 0;
  return { n, w, wr: n ? +(100 * ph).toFixed(0) : 0, lo: n ? +(100 * (mid - half)).toFixed(0) : 0, hi: n ? +(100 * (mid + half)).toFixed(0) : 0,
    avg: +avg.toFixed(2), t: sd ? +(avg / (sd / Math.sqrt(n))).toFixed(2) : 0, usd: r2(eq), worst: n ? Math.min(...T.map((t) => t.pnl)) : 0, dd: r2(dd) };
}

module.exports = { FlowEngine, buildVariants, stats, signal, dropAt };
