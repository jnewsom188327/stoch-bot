// Exit accounts: the whole account replayed with many exits at once (one market replay feeding hundreds of accounts).
// LOG-ONLY lab. Never trades, changes no rule. Uses LabCore, a copy of the core with richer exits; the shipped VibeCore is untouched.
//   exits: fixed { tp, sl } · step ratchet { sl, step } (every +step moves the stop up one step) · split [quick, runner] (half each)
//   free: true -> once the quick half is out, the runner rides on its own and the account can take the next mark
//         (the runner's cost is set aside from the balance until it closes, so sizing stays honest)
// Same marks, entries, sizing, day rules and one-trade-at-a-time as the bot; within a minute the stop is checked before the target.
const fs = require("fs");
const { VibeCore, view } = require("./core");
const { LiveDay } = require("./live");
const { replayDay } = require("./replay");

const leg = (e) => ({ stop: -e.sl / 100, tp: e.tp != null ? e.tp / 100 : null, step: e.step || null, best: 0, done: false, v: null });
function legBar(g, L, H) {
  if (g.done) return;
  if (L <= g.stop) { g.done = true; g.v = g.stop; g.stopped = true; return; }
  if (g.tp != null && H >= g.tp) { g.done = true; g.v = g.tp; return; }
  g.best = Math.max(g.best, H);
  if (g.step) { const s = Math.floor((g.best * 100) / g.step) * g.step; if (s >= g.step) g.stop = Math.max(g.stop, (s - g.step) / 100); }
}

class LabCore extends VibeCore {
  constructor(o) { super(o); this.runners = []; this.runnerTrades = []; }
  newDay(d, o) { this.runners = []; return super.newDay(d, o); }
  step(T) { this.walkRunners(T); return super.step(T); }
  walkPos(T, out) {
    const p = this.pos; if (!p || p.pending || p.exiting) return;
    const x = p.s.exit, m = p.m, base = p.px, slip = 0.01 / base;
    const P = view(m.P, T - m.tod), end = Math.min(P.done ? P.n : Infinity, p.i + 61);
    const L = (j) => (m.e * (1 + P.l[j] / 1000)) / base - 1, H = (j) => (m.e * (1 + P.h[j] / 1000)) / base - 1, C = (j) => (m.e * (1 + P.c[j] / 1000)) / base - 1;
    if (!p.legs) {
      const two = x.split && p.q >= 2, legs = x.split ? (two ? x.split : [x.split[0]]) : [{ tp: x.tp, sl: x.sl, step: x.step }];
      const qa = two ? Math.ceil(p.q / 2) : p.q;
      p.legs = legs.map((e, k) => ({ ...leg(e), q: two ? (k === 0 ? qa : p.q - qa) : p.q }));
    }
    const val = (g) => g.v - (g.stopped ? slip : 0);
    const close = (j, why) => this.exit(out, j, p.legs.reduce((s, g) => s + (g.q / p.q) * val(g), 0), why);
    for (let j = (p.j == null ? p.i : p.j) + 1; j < Math.min(end, P.n); j++) {
      p.j = j;
      for (const g of p.legs) legBar(g, L(j), H(j));
      if (p.legs.every((g) => g.done)) return close(j, "out");
      if (x.free && p.legs.length === 2 && p.legs[0].done) { // quick half out: book it, let the runner ride on its own
        const r = p.legs[1], q0 = p.legs[0].q;
        this.runners.push({ m, base, slip, j, end, g: r, q: r.q, day: this.st.day });
        this.st.balance -= r.q * 100 * base; // set aside the runner's cost
        p.q = q0; p.legs = [p.legs[0]];
        return this.exit(out, j, val(p.legs[0]), "quick half out (runner free)");
      }
      if (j === end - 1) { for (const g of p.legs) if (!g.done) { g.done = true; g.v = C(j); } return close(j, "60 min"); }
    }
    if (P.done && this.pos === p && p.i >= end - 1) { for (const g of p.legs) if (!g.done) { g.done = true; g.v = C(end - 1); } return close(end - 1, "end"); }
  }
  walkRunners(T, force = false) {
    for (const r of this.runners) {
      if (r.closed) continue;
      const m = r.m, P = view(m.P, force ? 1e9 : T - m.tod), lim = Math.min(r.end, P.n);
      const R = (a, j) => (m.e * (1 + a[j] / 1000)) / r.base - 1;
      for (let j = r.j + 1; j < lim && !r.g.done; j++) { r.j = j; legBar(r.g, R(P.l, j), R(P.h, j)); if (!r.g.done && j === r.end - 1) { r.g.done = true; r.g.v = R(P.c, j); } }
      if (!r.g.done && (force || (P.done && r.j >= lim - 1))) { r.g.done = true; r.g.v = lim ? R(P.c, lim - 1) : 0; }
      if (r.g.done) { r.closed = true; const v = r.g.v - (r.g.stopped ? r.slip : 0); this.st.balance += r.q * 100 * r.base * (1 + v); this.runnerTrades.push({ day: r.day, v, pnl: r.q * 100 * r.base * v }); }
    }
  }
  endDay() { this.walkRunners(1e9, true); }
}

// LiveDay has to see every account's watches and positions (so every path any account needs gets updated)
class FanDay extends LiveDay {
  needSyms() { const o = new Set(); for (const c of this.core.cores) { for (const w of c.watches) if (w.state === "watching") o.add(w.m.sym); for (const p of c.open) o.add(p.m.sym); for (const r of c.runners) if (!r.closed) o.add(r.m.sym); } return [...o]; }
  live(vm) { return this.core.cores.some((c) => c.watches.some((w) => w.m === vm && w.state === "watching") || c.open.some((p) => p.m === vm) || c.runners.some((r) => !r.closed && r.m === vm)); }
}

// the plans
const fixed = (tp, sl) => ({ tp, sl }), stepX = (st, sl) => ({ sl, step: st });
function plans({ grid = true } = {}) {
  const P = [];
  if (grid) {
    for (let tp = 5; tp <= 100; tp += 5) for (let sl = 5; sl <= 50; sl += 5) P.push({ id: `${tp}/-${sl}`, ex: fixed(tp, sl) });
    for (let st = 5; st <= 50; st += 5) { P.push({ id: `step ${st} (-${st})`, ex: stepX(st, st) }); if (st !== 25) P.push({ id: `step ${st} (-25)`, ex: stepX(st, 25) }); }
  } else for (const id of ["10/-25", "15/-25", "10/-50", "20/-20", "25/-25", "70/-20", "100/-25"]) { const [a, b] = id.split("/-").map(Number); P.push({ id, ex: fixed(a, b) }); }
  const Q = fixed(10, 25);
  for (const [n, r] of [["step 50 (-25)", stepX(50, 25)], ["step 20 (-25)", stepX(20, 25)], ["step 10 (-25)", stepX(10, 25)], ["100/-25", fixed(100, 25)], ["50/-25", fixed(50, 25)], ["hold 60m (-25)", stepX(1000, 25)]]) {
    P.push({ id: `split 10/-25 + ${n}`, ex: { split: [Q, r] } });
    P.push({ id: `split 10/-25 + ${n}, runner free`, ex: { split: [Q, r], free: true } });
  }
  return P;
}

// replay: files [{day,file}], rb, disabled, plans, caps -> one row per (plan, cap)
function runAccounts({ files, rb, disabled, planList = plans(), caps = [1, Infinity], transform = (B) => B }) {
  const accts = [];
  for (const p of planList) for (const cap of caps) {
    const r = JSON.parse(JSON.stringify(rb));
    for (const s of r.setups) s.exit = { ...p.ex, stop_pct: (p.ex.split ? p.ex.split[0] : p.ex).sl, trim: { at_pct: (p.ex.split ? p.ex.split[0] : p.ex).tp, share: 1 } };
    const st = { balance: 1000 }, a = { id: p.id, cap, st, trades: [], day: {} };
    a.core = new LabCore({ rb: r, state: st, mode: "sim", disabled, maxContracts: cap, log: (e, t) => e === "trade" && a.trades.push(t) });
    accts.push(a);
  }
  const fan = {
    cores: accts.map((a) => a.core), get watches() { return this.cores.flatMap((c) => c.watches); }, get pos() { return null; },
    marks: { push: (m) => { for (const c of fan.cores) c.marks.push(m); } },
    addMark(m) { let r = null; for (const c of this.cores) { const x = c.addMark(m); if (!r) r = x; } return r; },
    step(T) { for (const c of this.cores) c.step(T); return []; },
    newDay(d) { for (const c of this.cores) c.newDay(d); },
  };
  for (const { file, day } of files) {
    const B = transform(JSON.parse(fs.readFileSync(file, "utf8")));
    fan.newDay(B.day); const s0 = accts.map((a) => a.st.balance);
    replayDay(B, fan, { full: false, LiveDayClass: FanDay });
    accts.forEach((a, k) => { a.core.endDay(); a.day[day] = a.st.balance / s0[k] - 1; });
  }
  return accts.map((a) => {
    const D = Object.entries(a.day), comp = (f) => D.filter(f).reduce((s, [, x]) => s * (1 + x), 1) - 1, half = D.length ? D[Math.floor(D.length / 2)][0] : "";
    let eq = 1, pk = 1, dd = 0; for (const [, x] of D) { eq *= 1 + x; pk = Math.max(pk, eq); dd = Math.min(dd, eq / pk - 1); }
    const T = a.trades;
    return { id: a.id, cap: a.cap === Infinity ? "full" : String(a.cap), bal: a.st.balance, ret: a.st.balance / 1000 - 1, early: comp(([d]) => d < half), late: comp(([d]) => d >= half), half,
      n: T.length, runners: a.core.runnerTrades.length, won: T.filter((t) => t.v > 0).length, mins: T.reduce((s, t) => s + t.mins, 0) / Math.max(1, T.length),
      dd, green: D.filter(([, x]) => x > 0).length, red: D.filter(([, x]) => x < 0).length };
  });
}

function accountReport({ files, rb, disabled }) {
  const rows = runAccounts({ files, rb, disabled, caps: [1, 2, Infinity] });
  const P = (x) => (x >= 0 ? "+" : "") + Math.round(x * 100) + "%";
  const L = ["", "### Exits on the whole account (log-only)", `Every exit replayed on the real account (one trade at a time, day rules, ${files.length} days). Ranked by the weaker half (split at ${rows[0] && rows[0].half}). 1 contract = what the bot trades now.`];
  for (const cap of ["1", "2", "full"]) {
    const a = rows.filter((r) => r.cap === cap), cur = a.find((r) => r.id === "10/-25");
    L.push("", `**${cap === "1" ? "1 contract" : cap === "2" ? "2 contracts (splits need 2+)" : "50% of the account, compounding"}** · now 10/−25: ${P(cur.ret)} (${P(cur.early)} / ${P(cur.late)}), ${cur.red} red days, worst drop ${P(cur.dd)}`, "| exit | result | early / late | trades | won | red days | worst drop |", "|---|---|---|---|---|---|---|");
    const top = a.slice().sort((x, y) => Math.min(y.early, y.late) - Math.min(x.early, x.late)).slice(0, 8), splits = cap === "1" ? [] : a.filter((r) => /split/.test(r.id) && !top.includes(r));
    if (!top.includes(cur)) top.push(cur);
    for (const r of [...top, ...splits]) L.push(`| ${r.id === "10/-25" ? "**10/−25 (now)**" : r.id} | ${P(r.ret)} | ${P(r.early)} / ${P(r.late)} | ${r.n}${r.runners ? ` + ${r.runners} runners` : ""} | ${Math.round((r.won / Math.max(1, r.n)) * 100)}% | ${r.red} | ${P(r.dd)} |`);
  }
  return L;
}

module.exports = { LabCore, FanDay, runAccounts, accountReport, plans };
