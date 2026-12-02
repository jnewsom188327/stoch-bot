// Scalp geometry: angles, wedges, wicks, tempo and Vix Fix timing at every mark, and the search for a formula that holds on unseen days.
// LOG-ONLY. Never trades and never changes a rule (the user approves any change). Called by review.js each night.
// Everything here is known at the mark's close (no look-ahead): measured from the saved minute bars (vibe/bars).
//
// Angles are in ATRs per minute turned into degrees: 1 ATR per minute = 45°. "Your way" is up for calls, down for puts,
// so a negative run angle means price ran against the trade into the mark (the usual setup for a turn).
//   spy_run15_deg / spy_run5_deg  - SPY's angle over the last 15 / 5 minutes (your way)
//   spy_stall_deg                 - how flat the last 5 closes are (0 = dead flat)
//   spy_tops_deg / spy_bottoms_deg- slope of the last 10 bar highs / lows (your way); wedge = bottoms - tops (> 0 squeezing your way)
//   spy_wick_your                 - rejection wick on your side, share of the bar (last 3 bars)
//   spy_body_ratio / tempo        - candle bodies and bar size vs ATR (tempo < 0.9 = slow bars, > 1.05 = fast)
//   vf_my / vf_other              - Vix Fix 0-100: your side (fear for calls, greed for puts) and the other side
//   vf_peak / vf_min_since_peak   - highest your-side Vix Fix in the last 20 minutes and how long ago it was
//   vf_scissors_deg               - other side rising while your side falls (opening your way) = positive
//   cvf_stretch / cvf_scissors_deg- the same on Clean VF (ATR Vix Fix): your line vs its stretched level, scissors angle
//   opt_*                         - the 1-OTM option's own chart, in its own ATRs; opt_vs_spy = option angle minus SPY angle
const fs = require("fs");
const path = require("path");
const CVF = require("../cleanvf");
const { osi } = require("../marks");

const DEG = (x) => (Math.atan(x) * 180) / Math.PI;
const FEATS = ["spy_run15_deg", "spy_run5_deg", "spy_stall_deg", "spy_tops_deg", "spy_bottoms_deg", "spy_wedge_deg", "spy_wick_your", "spy_body_ratio", "tempo",
  "vf_my", "vf_other", "vf_scissors_deg", "vf_min_since_peak", "vf_peak", "cvf_stretch", "cvf_scissors_deg",
  "opt_run15_deg", "opt_run5_deg", "opt_stall_deg", "opt_wedge_deg", "opt_vf_my", "opt_vs_spy", "min_of_day"];

// The one formula that held on unseen days (Nov 3 - Dec 1): white dot puts, first green close entry.
// Its features are fixed; the weights are refit each night on the days before the day being scored.
const FORMULAS = [{ id: "white_dot_put_geometry", name: "white dot puts · first green close", kind: "D", side: "P", entry: "first_green_close",
  feats: ["spy_tops_deg", "spy_bottoms_deg", "spy_wick_your", "vf_my", "vf_peak"], since: "2026-12-02" }];

function series(rows, n) {
  const O = [], H = [], L = [], C = []; let last = null; const by = new Map(rows.map((r) => [r[0], r]));
  for (let i = 0; i < n; i++) { const r = by.get(i); if (r) { last = +r[4]; O.push(+r[1]); H.push(+r[2]); L.push(+r[3]); C.push(+r[4]); } else { O.push(last); H.push(last); L.push(last); C.push(last); } }
  const f = C.findIndex((v) => v != null); if (f < 0) return null; for (let i = 0; i < f; i++) O[i] = H[i] = L[i] = C[i] = C[f];
  return { O, H, L, C };
}
function atr(S, i, n = 14) { let s = 0, k = 0; for (let j = Math.max(1, i - n + 1); j <= i; j++) { s += Math.max(S.H[j] - S.L[j], Math.abs(S.H[j] - S.C[j - 1]), Math.abs(S.L[j] - S.C[j - 1])); k++; } return k ? s / k : null; }
function slope(a) { const n = a.length, mx = (n - 1) / 2; let my = 0; for (const v of a) my += v; my /= n; let num = 0, den = 0; for (let x = 0; x < n; x++) { num += (x - mx) * (a[x] - my); den += (x - mx) ** 2; } return num / den; }
function vf(S) {
  const n = S.C.length, wf = [], ws = [], F = [], G = [];
  for (let k = 0; k < n; k++) { const a = S.C.slice(Math.max(0, k - 21), k + 1), hc = Math.max(...a), lc = Math.min(...a); wf.push(((hc - S.L[k]) / hc) * 100); ws.push(((S.H[k] - lc) / lc) * 100); }
  for (let k = 0; k < n; k++) { const mf = Math.max(...wf.slice(Math.max(0, k - 49), k + 1)) || 1e-9, mg = Math.max(...ws.slice(Math.max(0, k - 49), k + 1)) || 1e-9; F.push((wf[k] / mf) * 100); G.push((ws[k] / mg) * 100); }
  return { F, G };
}

function makeMeasurer(files) {
  const cache = {}, fileOf = Object.fromEntries(files.map((f) => [f.day, f.file]));
  const dayCtx = (d) => {
    if (cache[d]) return cache[d];
    const b = JSON.parse(fs.readFileSync(fileOf[d], "utf8")), S = series(b.spy.map((r, i) => [i, r[1], r[2], r[3], r[4]]), b.spy.length);
    return (cache[d] = { b, S, V: vf(S), CV: CVF.cvf(S.O, S.H, S.L, S.C), opt: {} });
  };
  const optCtx = (ctx, sym) => { if (sym in ctx.opt) return ctx.opt[sym]; const r = ctx.b.opt[sym]; const S = r ? series(r, ctx.S.C.length) : null; return (ctx.opt[sym] = S ? { S, V: vf(S) } : null); };
  return function features(m) {
    if (!fileOf[m.d]) return null;
    const s = m.id.split("|")[4], d = s === "C" ? 1 : -1, i = m.tod, ctx = dayCtx(m.d), S = ctx.S;
    if (i < 31 || i >= S.C.length) return null;
    const a = atr(S, i); if (!a) return null;
    const f = {};
    f.spy_run15_deg = DEG((d * (S.C[i] - S.C[i - 15])) / 15 / a);
    f.spy_run5_deg = DEG((d * (S.C[i] - S.C[i - 5])) / 5 / a);
    f.spy_stall_deg = Math.abs(DEG(slope(S.C.slice(i - 4, i + 1)) / a));
    f.spy_tops_deg = DEG((d * slope(S.H.slice(i - 9, i + 1))) / a); f.spy_bottoms_deg = DEG((d * slope(S.L.slice(i - 9, i + 1))) / a);
    f.spy_wedge_deg = f.spy_bottoms_deg - f.spy_tops_deg;
    const rng = (j) => S.H[j] - S.L[j] || 1e-9, body = (j) => Math.abs(S.C[j] - S.O[j]);
    const wickYour = (j) => (d === 1 ? Math.min(S.O[j], S.C[j]) - S.L[j] : S.H[j] - Math.max(S.O[j], S.C[j])) / rng(j);
    f.spy_wick_your = (wickYour(i) + wickYour(i - 1) + wickYour(i - 2)) / 3;
    f.spy_body_ratio = (body(i) + body(i - 1) + body(i - 2)) / 3 / a;
    f.tempo = (rng(i) + rng(i - 1) + rng(i - 2) + rng(i - 3) + rng(i - 4)) / 5 / a;
    const my = d === 1 ? ctx.V.F : ctx.V.G, ot = d === 1 ? ctx.V.G : ctx.V.F;
    f.vf_my = my[i]; f.vf_other = ot[i];
    f.vf_scissors_deg = DEG((slope(ot.slice(i - 2, i + 1)) - slope(my.slice(i - 2, i + 1))) / 10);
    let pk = i; for (let j = i; j >= i - 20; j--) if (my[j] > my[pk]) pk = j;
    f.vf_min_since_peak = i - pk; f.vf_peak = my[pk];
    const cmy = d === 1 ? ctx.CV.fL : ctx.CV.gL, cth = d === 1 ? ctx.CV.fT : ctx.CV.gT, cot = d === 1 ? ctx.CV.gL : ctx.CV.fL;
    f.cvf_stretch = cmy[i] / (cth[i] || 1e-9); f.cvf_scissors_deg = DEG(slope(cot.slice(i - 2, i + 1)) - slope(cmy.slice(i - 2, i + 1)));
    const K = d === 1 ? Math.floor(S.C[i]) + 1 : Math.ceil(S.C[i]) - 1, oc = optCtx(ctx, osi(m.d, d === 1 ? "C" : "P", K));
    if (oc) { const O = oc.S, oa = atr(O, i); if (oa) {
      f.opt_run15_deg = DEG((O.C[i] - O.C[i - 15]) / 15 / oa); f.opt_run5_deg = DEG((O.C[i] - O.C[i - 5]) / 5 / oa);
      f.opt_stall_deg = Math.abs(DEG(slope(O.C.slice(i - 4, i + 1)) / oa));
      f.opt_wedge_deg = DEG(slope(O.L.slice(i - 9, i + 1)) / oa) - DEG(slope(O.H.slice(i - 9, i + 1)) / oa);
      f.opt_vf_my = oc.V.F[i]; f.opt_vs_spy = f.opt_run15_deg - f.spy_run15_deg;
    } }
    f.min_of_day = i;
    for (const k of Object.keys(f)) f[k] = +(+f[k]).toFixed(3);
    return f;
  };
}

// "Smart turn" (the user's idea, Dec 2): your side's Clean VF line blew well past its stretched line (1.5x+), peaked 5-15 minutes
// before the mark, and is now falling (stalled and turned). Any mark type. Held patiently: +10/+25/+50/+100% target vs a -25% stop,
// 60 minutes max, entry at the mark's close + $0.01 (same-minute stop counted first). Log-only.
const SMART = { peak: 1.5, from: 5, to: 15, since: "2026-12-02" };
function smartTurns(marks, files, day) {
  const fileOf = Object.fromEntries(files.map((f) => [f.day, f.file])), C = {}, TG = [0.1, 0.25, 0.5, 1], out = [];
  const ctx = (d) => { if (C[d]) return C[d]; const b = JSON.parse(fs.readFileSync(fileOf[d], "utf8")), S = b.spy; return (C[d] = { b, Cl: S.map((r) => +r[4]), cv: CVF.cvf(S.map((r) => +r[1]), S.map((r) => +r[2]), S.map((r) => +r[3]), S.map((r) => +r[4])) }); };
  for (const m of marks) {
    if (m.d > day || !fileOf[m.d]) continue;
    const [, t, , , s] = m.id.split("|"), c = ctx(m.d), i = m.tod; if (i < 31 || i >= c.Cl.length) continue;
    const my = s === "C" ? c.cv.fL : c.cv.gL, th = s === "C" ? c.cv.fT : c.cv.gT, r = (j) => my[j] / (th[j] || 1e-9);
    let pk = i; for (let j = i; j >= i - 20; j--) if (r(j) > r(pk)) pk = j;
    if (!(r(pk) >= SMART.peak && i - pk >= SMART.from && i - pk <= SMART.to && my[i] < my[i - 1])) continue;
    const px = c.Cl[i], K = s === "C" ? Math.floor(px) + 1 : Math.ceil(px) - 1, o = c.b.opt[osi(m.d, s, K)]; if (!o) continue;
    const by = new Map(o.map((x) => [x[0], x])), e = by.get(i); if (!e) continue; const ep = +e[4] + 0.01; if (ep < 0.06) continue;
    const res = TG.map((g) => { let last = ep; for (let j = i + 1; j <= Math.min(i + 60, c.Cl.length - 1); j++) { const x = by.get(j); if (!x) continue; last = +x[4]; if (+x[3] <= ep * 0.75) return Math.min(+x[4], ep * 0.75) / ep - 1; if (+x[2] >= ep * (1 + g)) return g; } return last / ep - 1; });
    out.push({ id: m.id, d: m.d, t, kind: m.id.split("|")[2] + (m.id.split("|")[2] === "P" ? m.id.split("|")[3] : ""), s, peak: r(pk), ago: i - pk, res });
  }
  return out;
}

// logistic regression (standardized features, light shrink)
function fit(train, feats) {
  const mu = {}, sd = {};
  for (const n of feats) { const a = train.map((r) => r.f[n] ?? 0); mu[n] = a.reduce((x, y) => x + y, 0) / a.length; sd[n] = Math.sqrt(a.reduce((x, y) => x + (y - mu[n]) ** 2, 0) / a.length) || 1; }
  const z = (r, n) => ((r.f[n] ?? mu[n]) - mu[n]) / sd[n];
  const w = Object.fromEntries(feats.map((n) => [n, 0])); let b = 0;
  for (let it = 0; it < 800; it++) {
    const g = Object.fromEntries(feats.map((n) => [n, 0])); let gb = 0;
    for (const r of train) { const p = 1 / (1 + Math.exp(-(b + feats.reduce((s, n) => s + w[n] * z(r, n), 0)))), e = p - r.win; gb += e; for (const n of feats) g[n] += e * z(r, n); }
    b -= (0.5 * gb) / train.length; for (const n of feats) w[n] -= 0.5 * (g[n] / train.length + 0.02 * w[n]);
  }
  return { score: (r) => b + feats.reduce((s, n) => s + w[n] * z(r, n), 0), w };
}
const wr = (a) => (a.length ? a.filter((r) => r.win).length / a.length : 0);
const P = (x) => Math.round(x * 100) + "%";

// marks: replay marks (m.id "day|time|kind|src|side", m.d, m.tod); ent: Map(mark -> {entry: standalone outcome})
function geometryReport({ marks, ent, files, day, dir }) {
  const features = makeMeasurer(files);
  const rows = [];
  for (const m of marks) { if (m.d > day) continue; let f = null; try { f = features(m); } catch { f = null; } if (f) rows.push({ m, f, o: ent.get(m) || {} }); }
  const kindOf = (r) => r.m.id.split("|")[2], sideOf = (r) => r.m.id.split("|")[4], srcOf = (r) => r.m.id.split("|")[3];

  // 1) the log: one row per mark per day, geometry + what each entry would have done (outcome is filled in after the fact)
  const ENTS = ["at_mark", "bid_under", "first_green_close", "dip_then_green"];
  const head = ["day", "time", "kind", "chart", "side", ...FEATS, ...ENTS.map((e) => e + "_pct")];
  const csv = [head.join(",")];
  for (const r of rows) { const [, t] = r.m.id.split("|"); csv.push([r.m.d, t, kindOf(r), srcOf(r), sideOf(r), ...FEATS.map((k) => r.f[k] ?? ""), ...ENTS.map((e) => (r.o[e] ? (r.o[e].v * 100).toFixed(1) : ""))].join(",")); }
  fs.writeFileSync(path.join(dir, "geometry_log.csv"), csv.join("\n") + "\n");

  const L = ["", "### Scalp geometry (log-only)"];
  const days = [...new Set(rows.map((r) => r.m.d))].sort();

  // 2) the formula(s): walk forward. Each day is scored by weights fit only on the days before it (5+ days of history).
  for (const F of FORMULAS) {
    const pool = rows.filter((r) => kindOf(r) === F.kind && sideOf(r) === F.side && r.o[F.entry]).map((r) => ({ ...r, win: r.o[F.entry].v > 0 ? 1 : 0, v: r.o[F.entry].v }));
    const fwd = [], today = [];
    for (let k = 5; k < days.length; k++) {
      const train = pool.filter((r) => r.m.d < days[k]), test = pool.filter((r) => r.m.d === days[k]);
      if (train.length < 40 || !test.length) continue;
      const fm = fit(train, F.feats), cut = train.map(fm.score).sort((a, b) => b - a)[Math.floor(train.length * 0.2)];
      for (const r of test) { const s = fm.score(r), top = s >= cut; fwd.push({ ...r, top, live: r.m.d >= F.since }); if (r.m.d === day) today.push({ r, s, top }); }
    }
    const top = fwd.filter((x) => x.top), liveTop = top.filter((x) => x.live);
    L.push(`**Formula: ${F.name}** (SPY tops/bottoms angles, wick, greed stretch). Each day scored by weights fit only on earlier days.`);
    L.push(`- forward record, top 20% of scores: ${top.filter((x) => x.win).length}/${top.length} (${P(wr(top))}) vs all ${P(wr(fwd))} · since logging began ${liveTop.filter((x) => x.win).length}/${liveTop.length}`);
    if (today.length) L.push(`- today: ${today.map(({ r, top: t }) => `${r.m.id.split("|")[1]} ${t ? "TOP" : "—"} ${r.win ? "won" : "lost"} ${sgn(r.v * 100)}%`).join(" · ")}`);
    else L.push(`- today: no white dot puts`);
  }

  // 2b) smart turns (Clean VF blew past its line, peaked 5-15 min ago, now turning), held for the bigger move
  const st = smartTurns(marks, files, day), stNew = st.filter((x) => x.d >= SMART.since), stDay = st.filter((x) => x.d === day);
  const avg = (a, k) => (a.length ? sgn((a.reduce((s, x) => s + x.res[k], 0) / a.length) * 100) + "%" : "–");
  L.push("", `**Smart turns** (Clean VF your side peaked ${SMART.peak}x+ its stretched line ${SMART.from}-${SMART.to} min before the mark, now falling; −25% stop, 60 min). Avg per trade by target:`);
  L.push(`| | n | +10% | +25% | +50% | +100% |`, `|---|---|---|---|---|---|`);
  for (const [lab, a] of [["all saved days", st], [`since ${SMART.since}`, stNew], ["today", stDay]]) L.push(`| ${lab} | ${a.length} | ${avg(a, 0)} | ${avg(a, 1)} | ${avg(a, 2)} | ${avg(a, 3)} |`);
  if (stDay.length) L.push(`- today: ${stDay.map((x) => `${x.t} ${x.kind} ${x.s === "C" ? "call" : "put"} → hold-to-100% ${sgn(x.res[3] * 100, 0)}%`).join(" · ")}`);

  // 2c) the same smart turns on the bot's own exit (+10% before -25%, 60 min), every entry, and with SPY price flat (stall < 8°)
  const smartIds = new Set(st.map((x) => x.id)), ENT4 = ["at_mark", "bid_under", "first_green_close", "dip_then_green"];
  const wrE = (a, e) => { const z = a.filter((r) => r.o[e]); return z.length ? `${z.filter((r) => r.o[e].v > 0).length}/${z.length}` : "–"; };
  L.push("", "Smart turns on the bot's exit (+10% before −25%), won/taken by entry:", "| | at mark | bid under | first green | dip then green |", "|---|---|---|---|---|");
  for (const [lab, f] of [["smart turn", (r) => smartIds.has(r.m.id)], ["smart turn + SPY flat", (r) => smartIds.has(r.m.id) && r.f.spy_stall_deg < 8]])
    for (const [when, g] of [["all days", () => true], [`since ${SMART.since}`, (r) => r.m.d >= SMART.since]]) { const a = rows.filter((r) => f(r) && g(r)); L.push(`| ${lab} · ${when} | ${ENT4.map((e) => wrE(a, e)).join(" | ")} |`); }

  // 3) the search: per mark type x entry, features that move the win rate 6+ points the same way in both halves of the saved days,
  //    then a formula on those, fit on one half and graded on the other (both ways). Only shown if it beats "take them all" both ways.
  const half = days[Math.floor(days.length / 2)], H1 = (r) => r.m.d < half;
  const TYPES = [["D", "C", "white dot calls"], ["D", "P", "white dot puts"], ["A", "C", "arrow calls"], ["A", "P", "arrow puts"],
    ["PSPY", "C", "SPY pane calls"], ["PSPY", "P", "SPY pane puts"], ["Pcall", "C", "call pane calls"], ["Pput", "P", "put pane puts"]];
  const found = [];
  for (const [k, s, name] of TYPES) for (const e of ENTS) {
    const pool = rows.filter((r) => (kindOf(r) + (kindOf(r) === "P" ? srcOf(r) : "")) === k && sideOf(r) === s && r.o[e]).map((r) => ({ ...r, win: r.o[e].v > 0 ? 1 : 0 }));
    if (pool.length < 90) continue;
    const stars = [];
    for (const n of FEATS) {
      const use = pool.filter((r) => r.f[n] != null); if (use.length < 90) continue;
      const v = use.map((r) => r.f[n]).sort((a, b) => a - b), t1 = v[Math.floor(v.length / 3)], t2 = v[Math.floor((2 * v.length) / 3)];
      const hv = (h) => { const a = use.filter(h); return wr(a.filter((r) => r.f[n] >= t2)) - wr(a.filter((r) => r.f[n] <= t1)); };
      const a1 = hv(H1), a2 = hv((r) => !H1(r));
      if (Math.sign(a1) === Math.sign(a2) && Math.abs(a1) >= 0.06 && Math.abs(a2) >= 0.06) stars.push({ n, up: a1 > 0 });
    }
    if (!stars.length) continue;
    const fs_ = stars.map((x) => x.n), A = pool.filter(H1), B = pool.filter((r) => !H1(r));
    const grade = (tr, te) => { const fm = fit(tr, fs_), sc = te.map((r) => ({ r, s: fm.score(r) })).sort((a, b) => b.s - a.s); const top = sc.slice(0, Math.max(1, Math.floor(sc.length * 0.2))).map((x) => x.r); return { all: wr(te), top: wr(top), n: top.length }; };
    const g1 = grade(A, B), g2 = grade(B, A);
    if (g1.top - g1.all >= 0.05 && g2.top - g2.all >= 0.05) found.push({ name, e, stars, g1, g2 });
  }
  L.push("", `**Formula search** (every mark type × entry, ${days.length} days, halves split at ${half}). Shown only if the fitted formula's top 20% beat taking them all on BOTH unseen halves:`);
  if (!found.length) L.push("- none today");
  for (const x of found.sort((a, b) => b.g1.top + b.g2.top - a.g1.top - a.g2.top).slice(0, 6))
    L.push(`- ${x.name} · ${x.e.replace(/_/g, " ")}: top 20% ${P(x.g1.top)} vs ${P(x.g1.all)} (late half, ${x.g1.n}) · ${P(x.g2.top)} vs ${P(x.g2.all)} (early half, ${x.g2.n}) · ${x.stars.map((s) => `${s.n} ${s.up ? "↑" : "↓"}`).join(", ")}`);
  L.push("_↑ = higher is better, ↓ = lower is better. Every mark's geometry is in spy0dte/vibe/geometry_log.csv._");
  return L;
}
const sgn = (x, d = 1) => (x >= 0 ? "+" : "") + x.toFixed(d);

module.exports = { geometryReport, makeMeasurer, smartTurns, SMART, FEATS, FORMULAS };
