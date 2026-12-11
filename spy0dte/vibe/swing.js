// SWING BREAKS, log-only (Dec 11, user: "are swing break styles at all in my bots?" -> score them nightly, never traded).
// The rule is the old live bot's (fadebot.js / shadow_src/swing.js, Nov 24): one flush = SPY's (or QQQ's) fear (calls) or greed (puts)
// at 95+ while the other side is 25 or under; the signal is the first minute after that where the pinned side falls AND the
// collapsed side rises in the same bar. Then it waits for a fresh flush. Scored on the bot's own saved bars (Nov 3 on), with the
// vibe trader's readings at the signal minute (strong_trend, day_your_way, vixfix_reversal, ...). See settings.js SWING for the versions.
const fs = require("fs");
const { toPublicSpy, toPublicOpt } = require("./replay");
const { computeMarks, coreT } = require("../marks");
const { spyArrays, readingsFor } = require("./readings");

const STEPS = { o1: 0, atm: 1, i1: 2, i2: 3 }; // strikes from the first out-of-the-money one: 1 OTM, near the money, 1 ITM, 2 ITM

/** every swing break of one saved day: [{ day, t, tod, s, run15, readings, paths: { i1: { rows: [[o,h,l,c]|null] from tod-15 } } }] */
function swingDay(B, sym = "SPY") {
  const day = B.day, spy = toPublicSpy(B), opt = {};
  for (const [s, r] of Object.entries(B.opt)) opt[s] = toPublicOpt(B, r);
  const X = computeMarks(day, spy, opt, sym);
  const R = X.rows, A = spyArrays(spy, coreT), t0 = R[0].t, out = [];
  const optArr = {};
  for (const [s, rows] of Object.entries(B.opt)) { const o = {}; for (const [i, oo, h, l, c] of rows) o[i] = [+oo, +h, +l, +c]; optArr[s] = o; }
  const osi = (cp, K) => sym + day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10) + cp + String(Math.round(K * 1000)).padStart(8, "0");
  const atrPct = (i) => { if (i < 14) return 0; let s = 0; for (let k = i - 13; k <= i; k++) s += Math.max(R[k].h - R[k].l, Math.abs(R[k].h - R[k - 1].c), Math.abs(R[k].l - R[k - 1].c)); return (100 * (s / 14)) / R[i].c; };
  for (const side of ["C", "P"]) {
    const Lg = side === "C", d = Lg ? 1 : -1;
    let armed = false;
    for (let i = 31; i < R.length - 1 && i < 330; i++) {
      const hi = Lg ? R[i].F : R[i].G, lo = Lg ? R[i].G : R[i].F, hp = Lg ? R[i - 1].F : R[i - 1].G, lp = Lg ? R[i - 1].G : R[i - 1].F;
      if (hi >= 95 && lo <= 25) armed = true;
      if (!armed || !(hi < hp && lo > lp)) continue;
      armed = false;
      const tod = Math.round((R[i].t - t0) / 60), px = R[i].c, K0 = Lg ? Math.floor(px) + 1 : Math.ceil(px) - 1;
      const paths = {};
      for (const [name, st] of Object.entries(STEPS)) {
        const K = Lg ? K0 - st : K0 + st, o = optArr[osi(side, K)];
        if (!o) continue;
        const rows = [];
        for (let k = tod - 15; k <= Math.min(389, tod + 150); k++) rows.push(o[k] || null);
        paths[name] = { sym: osi(side, K), rows };
      }
      if (!paths.i1) continue;
      const m = { k: "S", s: side, src: "swing", tod, ts: R[i].t, tw: d * (R[i].col || 0) > 0 ? 1 : 0, ag: d * (R[i].ag || 0), busy: atrPct(i) >= 0.048 ? 1 : 0, kill: 0, e: null };
      out.push({ day, t: R[i].hm || "", tod, s: side, run15: +(d * (R[Math.max(0, i - 15)].c - px)).toFixed(3), readings: readingsFor(m, A, X.marks, X.stalls).readings, paths });
    }
  }
  return out.sort((a, b) => a.tod - b.tod);
}

// entries on a path (row 15 = the signal minute): { j: row of the entry bar, px }
const ENTRY = {
  next_open: (p) => { const r = p.rows[16]; return r ? { j: 16, px: r[0] } : null; },
  bid_5_under: (p) => { const r = p.rows[15]; if (!r) return null; const lim = Math.floor(r[3] * 0.95 * 100) / 100;
    for (let k = 16; k <= 21; k++) { const b = p.rows[k]; if (b && b[2] <= lim) return { j: k, px: lim }; } return null; },
};
// exits on the bars after the entry, the stop checked first in each bar. Returns % on the contract.
function walk(p, en, x) {
  const e = en.px, last = Math.min(p.rows.length - 1, en.j + x.hold);
  let best = 0, stop = -x.stop, armed = false, lastC = null;
  for (let k = en.j + 1; k <= last; k++) {
    const b = p.rows[k]; if (!b) continue;
    const H = (b[1] / e - 1) * 100, L = (b[2] / e - 1) * 100, C = (b[3] / e - 1) * 100; lastC = C;
    if (x.type === "fixed") {
      if (L <= stop) return stop;
      if (H >= x.target) return x.target;
    } else { // ratchet: -stop until +arm, then lock arm-5 and step 5 behind each new 5% high; out at `cut` min if it never armed
      if (L <= stop) return stop;
      best = Math.max(best, H);
      if (!armed && best >= x.arm) armed = true;
      if (armed) stop = Math.max(stop, 5 * Math.floor(best / 5) - 5);
      if (!armed && x.cut && k - en.j >= x.cut) return C;
    }
  }
  return lastC == null ? null : x.type === "ratchet" ? Math.max(lastC, stop) : lastC;
}

function grade(sig, v) {
  if (v.after && sig.tod < v.after) return null;
  if (v.run15 && (sig.run15 < v.run15[0] || sig.run15 > v.run15[1])) return null;
  if ((v.require || []).some((k) => sig.readings[k] !== 1)) return null;
  const p = sig.paths[v.strike]; if (!p) return null;
  const en = ENTRY[v.entry](p); if (!en || !(en.px > 0.05)) return null;
  const r = walk(p, en, v.exit);
  return r == null ? null : { r, px: en.px };
}

/** the review's section: each version on every saved day, since its start, and today */
function swingReport({ files, day, sym, versions }) {
  const L = ["", "### Swing breaks (log-only, never traded)", "The old live bot's swing break (fear or greed pinned 95+ with the other side 25 or under, then both break the same minute), on the saved bars with the vibe trader's readings. 1 contract, % on the contract."];
  const all = [];
  for (const f of files) { try { all.push(...swingDay(JSON.parse(fs.readFileSync(f.file, "utf8")), sym)); } catch (e) { /* a day without option bars */ } }
  const rows = ["| version | all saved days | since it started | today |", "|---|---|---|---|"];
  const cell = (a, big) => { if (!a.length) return "–"; const w = a.filter((x) => x.r > 0).length, avg = a.reduce((s, x) => s + x.r, 0) / a.length; return `${w}/${a.length} · ${avg >= 0 ? "+" : ""}${avg.toFixed(1)}%${big ? ` · ${a.filter((x) => x.r >= 75).length} big` : ""}`; };
  const today = [];
  for (const v of versions) {
    const g = all.map((s) => ({ s, o: grade(s, v) })).filter((x) => x.o).map((x) => ({ ...x.o, s: x.s }));
    const nw = g.filter((x) => x.s.day >= v.since), td = g.filter((x) => x.s.day === day), big = v.exit.target >= 75;
    const ready = !big && nw.length >= 15 && nw.filter((x) => x.r > 0).length / nw.length >= 0.85 ? " ✅ ready to propose" : "";
    rows.push(`| ${v.name} | ${cell(g, big)} | ${cell(nw, big)}${ready} | ${cell(td, big)} |`);
    if (v.id !== "sw_all") for (const x of td) today.push(`${x.s.t} ${x.s.s === "C" ? "call" : "put"} · ${v.id} · ${x.r >= 0 ? "+" : ""}${x.r.toFixed(0)}%`);
  }
  L.push(...rows);
  const n = all.filter((s) => s.day === day).length;
  L.push(`- Today: ${n} swing break${n === 1 ? "" : "s"}${today.length ? ` · ${today.join(" · ")}` : ""}`);
  L.push("_Promote a +10% version with your OK after 85%+ won on 15+ new trades. Big = +75% or more (the big-winner version holds up to 2 hours)._");
  return L;
}

module.exports = { swingDay, swingReport, grade, ENTRY, walk };
