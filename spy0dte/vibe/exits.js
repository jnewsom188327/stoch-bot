// Exit lab: every mark, every entry type, run through many exits (every 5% target × every 5% stop, step ratchets 5–50, trails) + heat on every trade.
// LOG-ONLY. Never trades and never changes a rule (the user approves any change). Called by review.js each night.
// Same entry and price path as the bot (core.js standalone): entry fill = the entry's price + $0.01, exits from the bar after the
// entry, 60 minutes max. Within a minute the stop is checked before the target (the bars can't say which came first: conservative).
const { ENTRY, hm2tod, view, triggerOk } = require("./core");

// --- the exits -------------------------------------------------------------------------------------------------------------
// fixed: { tp, sl }                     all out at +tp% or -sl%
// ratchet: { sl, step }                 every +step% gained moves the stop up one step (first step = break-even: +10 -> 0, +20 -> +10 ...)
// trail: { sl, arm, trail }             -sl% until the trade is +arm%; then the stop trails trail% points under the best price
// ratchet/trail can also take a cap tp (all out there)
const PLANS = [];
for (let tp = 5; tp <= 100; tp += 5) for (let sl = 5; sl <= 50; sl += 5) PLANS.push({ id: `${tp}/-${sl}`, kind: "fixed", tp, sl });
// step ratchets: stop at -step (or -25), every +step gained moves the stop up one step (+step -> 0, +2*step -> +step ...)
for (let st = 5; st <= 50; st += 5) { PLANS.push({ id: `step ${st} (-${st})`, kind: "ratchet", sl: st, step: st }); if (st !== 25) PLANS.push({ id: `step ${st} (-25)`, kind: "ratchet", sl: 25, step: st }); }
for (const sl of [15, 20, 25]) for (const [arm, trail] of [[10, 10], [15, 10], [20, 15], [30, 20]]) PLANS.push({ id: `trail ${trail} after +${arm} (-${sl})`, kind: "trail", sl, arm, trail });
const CURRENT = "10/-25";

// the trade's path in % of the fill: h/l/c[k] for the k-th minute after the entry bar (k = 1..60)
function tradePath(m, entryType, window) {
  const P = view(m.P, 1e9), en = ENTRY[entryType](P, 0);
  if (!en || en === "wait") return null;
  const start = m.tod + en.i;
  if (start < hm2tod(window[0]) || start >= hm2tod(window[1]) || start < 15) return null;
  const px = m.e * (1 + en.p / 1000) + 0.01, end = Math.min(P.n, en.i + 61), R = (a, j) => (m.e * (1 + a[j] / 1000)) / px - 1;
  const h = [], l = [], c = [];
  for (let j = en.i + 1; j < end; j++) { h.push(R(P.h, j)); l.push(R(P.l, j)); c.push(R(P.c, j)); }
  if (!c.length) return null;
  return { h, l, c, px, start, slip: 0.01 / px };
}

function runPlan(T, p) {
  const n = T.c.length, sl = p.sl / 100;
  let stop = -sl, best = 0;
  for (let k = 0; k < n; k++) {
    if (T.l[k] <= stop) return { v: stop - T.slip, k: k + 1, why: "stop" };
    if (p.tp != null && T.h[k] >= p.tp / 100) return { v: p.tp / 100, k: k + 1, why: "target" };
    best = Math.max(best, T.h[k]);
    if (p.kind === "ratchet") { const s = Math.floor((best * 100) / p.step) * p.step; if (s >= p.step) stop = Math.max(stop, (s - p.step) / 100); }
    if (p.kind === "trail" && best >= p.arm / 100) stop = Math.max(stop, best - p.trail / 100);
  }
  return { v: T.c[n - 1], k: n, why: "60 min" };
}

// heat: worst point (MAE), best point (MFE), minutes to the best, and the worst heat taken before first reaching +10%
function heat(T) {
  let mae = 0, mfe = 0, kBest = 0, before10 = null, low = 0;
  for (let k = 0; k < T.c.length; k++) {
    low = Math.min(low, T.l[k]); mae = Math.min(mae, T.l[k]);
    if (T.h[k] > mfe) { mfe = T.h[k]; kBest = k + 1; }
    if (before10 == null && T.h[k] >= 0.1) before10 = low;
  }
  return { mae, mfe, kBest, before10 };
}

const TRIGGERS = [["white dot calls", { mark: "white dot", side: "call" }], ["white dot puts", { mark: "white dot", side: "put" }],
  ["arrow calls", { mark: "arrow", side: "call" }], ["arrow puts", { mark: "arrow", side: "put" }],
  ["SPY pane calls", { mark: "pane arrow", chart: "SPY", side: "call" }], ["SPY pane puts", { mark: "pane arrow", chart: "SPY", side: "put" }],
  ["call pane calls", { mark: "pane arrow", chart: "call", side: "call" }], ["put pane puts", { mark: "pane arrow", chart: "put", side: "put" }]];
const ENTS = ["at_mark", "bid_under", "first_green_close", "dip_then_green"];
const P0 = (x) => (x >= 0 ? "+" : "") + (x * 100).toFixed(1) + "%";

// groups: [{ name, marks, entry }] -> per group: each plan's avg/win/minutes, all days and split in halves; walk-forward pick
function scoreGroup(trades, half) {
  const out = {};
  for (const p of PLANS) {
    const r = trades.map((T) => ({ d: T.d, ...runPlan(T, p) }));
    const s = (a) => (a.length ? { avg: a.reduce((x, y) => x + y.v, 0) / a.length, win: a.filter((y) => y.v > 0).length / a.length, mins: a.reduce((x, y) => x + y.k, 0) / a.length, n: a.length } : null);
    out[p.id] = { all: s(r), h1: s(r.filter((x) => x.d < half)), h2: s(r.filter((x) => x.d >= half)) };
  }
  return out;
}

function exitReport({ marks, rb, setups, disabled, day, files }) {
  const win = rb.account.entry_window, days = [...new Set(files.filter((f) => f.day <= day).map((f) => f.day))].sort(), half = days[Math.floor(days.length / 2)];
  const live = marks.filter((m) => m.d <= day && m.P);
  const cache = new Map();
  const path = (m, e) => { const k = m.id + "|" + e; if (!cache.has(k)) { const T = tradePath(m, e, win); cache.set(k, T ? { ...T, d: m.d, m } : null); } return cache.get(k); };

  const L = ["", "### Exits (log-only): which exit pays best, and the heat taken"];
  L.push(`Every signal run through ${PLANS.length} exits (every 5% target × every 5% stop, step ratchets 5–50, trails). The best is picked on one half of the days (split at ${half}) and graded on the other, so it isn't just fitted. Current exit: +10 / −25.`);

  // 1) the shipped setups, each on its own signals
  const rows = [];
  L.push("", "| setup | trades | heat: worst / best / min to best | now +10/−25 | best on unseen half (picked early → late · late → early) |", "|---|---|---|---|---|");
  for (const s of setups) {
    if (disabled[s.id]) continue;
    const T = live.filter((m) => triggerOk(m, s.trigger) && s.require.every((a) => m.readings && (m.readings[a] === true || m.readings[a] === 1))).map((m) => path(m, s.entry.type)).filter(Boolean);
    if (T.length < 10) continue;
    rows.push(line(s.name, T));
  }
  // 2) every mark type x entry (all signals, no readings required)
  L.push(...rows, "", "Every mark type × entry, all signals (no readings required):", "| mark · entry | trades | heat: worst / best / min to best | now +10/−25 | best on unseen half (picked early → late · late → early) |", "|---|---|---|---|---|");
  for (const [name, tr] of TRIGGERS) for (const e of ENTS) {
    const T = live.filter((m) => triggerOk(m, tr)).map((m) => path(m, e)).filter(Boolean);
    if (T.length >= 30) L.push(line(`${name} · ${e.replace(/_/g, " ")}`, T));
  }
  L.push("_Heat: median worst drawdown / median best gain / median minutes to the best gain, over the 60 minutes after the entry._");

  function line(name, T) {
    const sc = scoreGroup(T, half), cur = sc[CURRENT].all;
    const pick = (h) => PLANS.map((p) => p.id).filter((id) => sc[id][h] && sc[id][h].n >= 5).sort((a, b) => sc[b][h].avg - sc[a][h].avg)[0];
    const pe = pick("h1"), pl = pick("h2");
    const H = T.map(heat), med = (a) => { a = a.slice().sort((x, y) => x - y); return a[a.length >> 1]; };
    const fmt = (id, h) => (id && sc[id][h] ? `**${id}** ${P0(sc[id][h].avg)} (vs ${P0(sc[CURRENT][h].avg)})` : "–");
    return `| ${name} | ${T.length} | ${P0(med(H.map((x) => x.mae)))} / ${P0(med(H.map((x) => x.mfe)))} / ${med(H.map((x) => x.kBest))}m | ${P0(cur.avg)}, ${Math.round(cur.win * 100)}% won, ${cur.mins.toFixed(0)}m | ${fmt(pe, "h2")} · ${fmt(pl, "h1")} |`;
  }

  // the log: every mark x entry, its heat and what a few key exits would have done
  const KEY = ["5/-5", "10/-10", "10/-25", "10/-50", "15/-15", "15/-25", "20/-20", "25/-25", "30/-30", "50/-25", "70/-20", "100/-25", "step 50 (-25)", "step 10 (-25)", "trail 10 after +10 (-25)", "trail 15 after +20 (-20)"];
  const csv = [["day", "time", "kind", "chart", "side", "entry", "fill", "worst_pct", "best_pct", "min_to_best", "worst_before_plus10_pct", ...KEY.map((k) => k.replace(/[ ()+]/g, "_").replace(/__+/g, "_").replace(/_$/, ""))].join(",")];
  const byId = Object.fromEntries(PLANS.map((p) => [p.id, p]));
  for (const m of live) for (const e of ENTS) {
    const T = path(m, e); if (!T) continue; const h = heat(T), [, t, k, src, sd] = m.id.split("|");
    csv.push([m.d, t, k, src, sd, e, T.px.toFixed(2), (h.mae * 100).toFixed(1), (h.mfe * 100).toFixed(1), h.kBest, h.before10 == null ? "" : (h.before10 * 100).toFixed(1), ...KEY.map((id) => (runPlan(T, byId[id]).v * 100).toFixed(1))].join(","));
  }
  return { lines: L, csv: csv.join("\n") + "\n" };
}

module.exports = { exitReport, PLANS, runPlan, heat, tradePath, scoreGroup, CURRENT };
