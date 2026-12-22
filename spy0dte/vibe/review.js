// Daily review of the vibe trader: better or worse, weak spots, and possible new edges. Never changes a rule (the user approves changes).
//   node spy0dte/vibe/review.js [YYYY-MM-DD]     (default: the latest day with saved bars)  -> spy0dte/vibe/reviews/<day>.md
// Every day it:
//   1. replays every saved day (Nov 3 on) through the bot's own live pipeline (replay.js = live.js + core.js), as the bot ships
//   2. compares today's LIVE trades (state.json) with what the rules said on today's bars: missed / extra trades, fill slippage
//   3. scores each setup on its own on every signal (all days, last 10, today) and flags any under 80% on its last 10 (rulebook nightly_review)
//   4. lists today's weak spots: losers, winners skipped because a trade was open, entries that didn't fill
//   5. scans trigger x reading combos for new candidates: 85%+ on 15+ trades across 5+ days (rulebook nightly_review), not already a setup
const fs = require("fs");
const path = require("path");
const { loadRulebook, standalone, yes, triggerOk } = require("./core");
const { dayFiles, runReplay } = require("./replay");
const { swingReport } = require("./swing"); // swing breaks, log-only (Dec 11)
const { SWING = [] } = require("./settings");
// VIBE_SYM=QQQ VIBE_DIR=vibe_qqq (Dec 3): review the QQQ Public bot from its own folder and rulebook (no disabled or log-only setups).
const OTHER = process.env.VIBE_DIR && process.env.VIBE_DIR !== "vibe";
const { DISABLED, SHADOW = [] } = OTHER ? (process.env.VIBE_DIR === "vibe_qqq" ? { DISABLED: require("./settings").DISABLED_QQQ, SHADOW: require("./settings").SHADOW_QQQ } : process.env.VIBE_DIR === "vibe_spy_pub" ? { DISABLED: require("./settings").DISABLED_SPY_PUB, SHADOW: [] } : { DISABLED: {}, SHADOW: [] }) : require("./settings");
const CVF = require("../cleanvf");
const { osi } = require("../marks");
const { geometryReport, makeMeasurer } = require("./geometry");
const { exitReport } = require("./exits");
const { bid8Report } = require("./bid8");
const { volTagReport } = require("./voltag");
const { accountReport } = require("./exit_accounts");

const DIR = OTHER ? path.join(__dirname, "..", process.env.VIBE_DIR) : __dirname;
const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
const usd = (x) => (x < 0 ? "-$" : "$") + Math.abs(Math.round(x)).toLocaleString("en-US");
const sgn = (x, d = 1) => (x >= 0 ? "+" : "") + x.toFixed(d);
const KIND = { D: "white dot", A: "arrow", P: "pane arrow" };

// readings that are known at the mark (no look-ahead), for the combo scan
const READS = ["trend_your_way", "shade_ok", "shade_your_way", "option_trend_your_way", "busy", "strong_trend", "spy_30m_your_way", "ran_hard", "stalled",
  "shrinking", "fg80", "reversal", "vixfix_reversal", "first_of_kind", "first_dots", "two_charts", "pane_with", "dot_before", "near_extreme", "day_your_way", "under_3"];
const TRIGGERS = [
  { mark: "white dot", side: "call" }, { mark: "white dot", side: "put" }, { mark: "arrow", side: "call" }, { mark: "arrow", side: "put" },
  { mark: "pane arrow", chart: "SPY", side: "call" }, { mark: "pane arrow", chart: "SPY", side: "put" },
  { mark: "pane arrow", chart: "call", side: "call" }, { mark: "pane arrow", chart: "put", side: "put" },
];
const ENTRIES = ["at_mark", "bid_under", "first_green_close", "dip_then_green"];
const trigName = (t) => (t.chart ? `${t.chart} pane ` : t.mark === "white dot" ? "white dot " : "arrow ") + t.side + "s";

function main() {
  const rb = loadRulebook(OTHER ? path.join(DIR, "rulebook.json") : undefined);
  const files = dayFiles();
  if (!files.length) throw new Error("no saved bars");
  const day = process.argv[2] || files[files.length - 1].day;
  if (!files.some((f) => f.day === day)) throw new Error(`no bars saved for ${day} (spy0dte/vibe/bars/bars_${day}.json): run pull_bars.js after the close`);
  const upto = files.filter((f) => f.day <= day);

  // 1) the model account, as the bot ships, over every day up to today (full paths kept for the standalone scoring)
  const MAX_OPEN = Math.min(2, Math.max(1, parseInt(process.env.VIBE_MAX_OPEN || "1", 10) || 1)); // as the bot trades (VIBE_MAX_OPEN)
  const M = runReplay({ disabled: DISABLED, files: upto, full: true, rb, maxOpen: MAX_OPEN });
  M.one = runReplay({ disabled: DISABLED, files: upto, rb, maxOpen: MAX_OPEN, maxContracts: 1 }); // the model at the live size, for the day-by-day table
  const days = upto.map((f) => f.day);
  const byDay = {};
  for (const t of M.trades) (byDay[t.day] = byDay[t.day] || []).push(t);
  const dayRet = (d) => { const T = byDay[d] || []; if (!T.length) return 0; const start = T[0].eq - T[0].pnl; return (T[T.length - 1].eq / start - 1) * 100; };
  const model = byDay[day] || [];

  // 2) live trades today (state.json is committed by the bot at the end of each run)
  let st = {}; try { st = JSON.parse(fs.readFileSync(path.join(DIR, "state.json"), "utf8")); } catch {}
  const live = (st.trades || []).filter((t) => t.day === day && t.live);
  const dry = (st.trades || []).filter((t) => t.day === day && !t.live);
  const key = (t) => `${t.t} ${t.setup}`;
  const mk = new Map(model.map((t) => [key(t), t])), lk = new Map(live.map((t) => [key(t), t]));
  let rows = [];
  try { // one row per mark (a restart logs the morning's marks again)
    const seen = new Set();
    rows = readCsv(path.join(DIR, "marks_log.csv")).filter((r) => r.day === day).reverse()
      .filter((r) => { const k = [r.time, r.kind, r.chart, r.side].join("|"); if (seen.has(k)) return false; seen.add(k); return true; }).reverse();
  } catch {}
  // Dec 10: why a rules trade wasn't bought live. The bot writes marks_log.csv only when its run ends; on Dec 10 GitHub's 6-hour job
  // limit cut the SPY run off at 3:11 PM, so every miss read "no live log row". The day's log (logs/<day>.jsonl) is committed even
  // then, so fall back to it. Also: a live mark a minute or two off the rules' one (live saw the 10:51 dot at 10:50, a strike over),
  // and a mark live saw but didn't match (QQQ 11:23: "missing two_charts" when live judged it).
  const tmin = (s) => { const [h, m] = String(s).split(":").map(Number); return (h < 9 ? h + 12 : h) * 60 + m; };
  let ev = [];
  try { ev = fs.readFileSync(path.join(DIR, "logs", day + ".jsonl"), "utf8").split("\n").filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch {}
  if (!rows.length) {
    const seen = new Set();
    for (const e of ev) {
      if (e.event !== "mark") continue;
      const k = [e.t, e.k, e.src, e.s].join("|"); if (seen.has(k)) continue; seen.add(k);
      const late = e.at ? Math.max(0, tmin(e.at.slice(0, 5)) - 1 - tmin(e.t)) : ""; // bar closes at t+1; seen at "at"
      rows.push({ time: e.t, side: e.s === "C" ? "call" : "put", contract: e.sym, matched: (e.matched || []).join("+"), skip: e.skip || "", seen_late_min: late });
    }
  }
  const evWhy = new Map();
  for (const e of ev) {
    if (!e.setup || !e.mark) continue;
    const why = e.event === "rule_skip" || e.event === "entry_skip" || e.event === "entry_cancel" || e.event === "entry_failed" ? e.why
      : e.event === "entry_refused" ? `broker ${String(e.status || "").toLowerCase()} the bid` : null;
    if (why && !evWhy.has(`${e.mark}|${e.setup}`)) evWhy.set(`${e.mark}|${e.setup}`, why);
  }
  const sideOf = (sym) => (/\d{6}C\d/.test(sym || "") ? "call" : "put");
  const lateOf = (r) => (+r.seen_late_min >= 3 ? ` · the mark reached the bot ${r.seen_late_min} min late` : "");
  const whyOf = (r, id) => { const s = (r.skip || "").split(" · ").find((x) => x.startsWith(id + ":")); const e = evWhy.get(`${r.time}|${id}`); const w = s || (e ? `${id}: ${e}` : null); return w && w + lateOf(r); };
  const skipOf = (t) => {
    let r = rows.find((x) => x.time === t.t && (x.matched || "").includes(t.setup));
    if (r) return whyOf(r, t.setup) || r.skip || `${t.setup}: matched live, no reason saved`;
    const side = sideOf(t.sym);
    const near = rows.filter((x) => (x.matched || "").includes(t.setup) && Math.abs(tmin(x.time) - tmin(t.t)) <= 2 && (!x.side || x.side === side))
      .sort((a, b) => Math.abs(tmin(a.time) - tmin(t.t)) - Math.abs(tmin(b.time) - tmin(t.t)));
    if (near.length) {
      r = near[0];
      const strike = r.contract && t.sym && r.contract !== t.sym ? ` on ${r.contract.slice(-9)} (rules: ${t.sym.slice(-9)})` : "";
      return `live saw it at ${r.time}${strike}: ${whyOf(r, t.setup) || "matched, no reason saved"}`;
    }
    const same = rows.filter((x) => x.time === t.t && (!x.side || x.side === side));
    if (same.length) return `live didn't match it: ${same.map((x) => x.skip).filter(Boolean).join(" · ") || "no setup"}`;
    return ev.length ? "live never saw this mark" : "no live log row";
  };

  // 3) every setup on its own, on every signal
  const marks = M.marks, rec = {};
  // TEMPO (Dec 1, the user's read: "speed and tempo of price action was weird today, kinda slow"):
  // at each mark, SPY's average 1-minute bar (high - low) over the last 15 min, divided by the average 1-minute bar of the
  // 5 saved days before (9:45 AM - 1:00 PM). 1.0 = normal, under 0.8 = slow, over 1.25 = fast. Day tempo = the same over 9:45-1:00.
  const rangeOf = {}, dayTempo = {};
  for (const f of upto) { const B = JSON.parse(fs.readFileSync(f.file, "utf8")); rangeOf[f.day] = B.spy.map((r) => +r[2] - +r[3]); }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const normalFor = (d) => { const prev = days.filter((x) => x < d).slice(-5); return prev.length ? mean(prev.flatMap((x) => rangeOf[x].slice(15, 210))) : null; };
  for (const d of days) { const n = normalFor(d); dayTempo[d] = n ? mean(rangeOf[d].slice(15, 210)) / n : null; }
  for (const m of marks) { const n = normalFor(m.d), r = rangeOf[m.d]; if (!n || m.tod < 15) continue; m.tempo = mean(r.slice(m.tod - 14, m.tod + 1)) / n; }
  const tempoBin = (t) => (t == null ? "?" : t < 0.8 ? "slow" : t > 1.25 ? "fast" : "normal");
  // Clean VF "chart running against" at each mark (SPY, the 1-OTM call and put charts), as the old live bot's filter
  for (const f of upto) {
    const B = JSON.parse(fs.readFileSync(f.file, "utf8")), C = B.spy.map((r) => +r[4]);
    const vS = CVF.cvf(B.spy.map((r) => +r[1]), B.spy.map((r) => +r[2]), B.spy.map((r) => +r[3]), C), vo = {};
    const of = (sym) => { if (sym in vo) return vo[sym]; const r = B.opt[sym]; const x = r ? CVF.dense(r, C.length) : null; return (vo[sym] = x ? CVF.cvf(x.O, x.H, x.L, x.C) : null); };
    for (const m of marks.filter((x) => x.d === B.day)) {
      const Lg = m.s === "C", px = C[m.tod]; if (px == null) continue;
      const s = CVF.view(vS, m.tod, Lg), my = CVF.view(of(osi(B.day, Lg ? "C" : "P", Lg ? Math.floor(px) + 1 : Math.ceil(px) - 1)), m.tod, true), ot = CVF.view(of(osi(B.day, Lg ? "P" : "C", Lg ? Math.ceil(px) - 1 : Math.floor(px) + 1)), m.tod, false);
      if (!s) continue;
      const against = !!(s.against || (my && my.against) || (ot && ot.against));
      m.readings.cvf_against = against ? 1 : 0; m.readings.cvf_ok = against ? 0 : 1;
    }
  }
  const setups = rb.setups;
  for (const s of setups) rec[s.id] = [];
  for (const m of marks) for (const s of setups) {
    if (!triggerOk(m, s.trigger) || !s.require.every((a) => yes(m, a)) || s.veto.some((a) => yes(m, a))) continue;
    const o = standalone(m, s); if (o) rec[s.id].push({ d: m.d, t: m.t, win: o.v > 0, v: o.v, m });
  }

  // 4) weak spots today
  const todayMarks = marks.filter((m) => m.d === day);
  const skippedWinners = [];
  for (const s of setups) for (const r of rec[s.id].filter((x) => x.d === day && x.win)) {
    const traded = model.some((t) => t.t === r.t && t.setup === s.id);
    if (!traded && !DISABLED[s.id]) skippedWinners.push(`${r.t} ${s.id}`);
  }

  // 5) combo scan: every trigger x entry x (one or two readings) on every mark, standalone
  const ent = new Map(); // mark -> entry type -> outcome
  for (const m of marks) { const o = {}; for (const e of ENTRIES) o[e] = standalone(m, { entry: { type: e }, window: rb.account.entry_window, exit: setups[0].exit }); ent.set(m, o); }
  const have = new Set(setups.map((s) => [trigName(s.trigger), s.entry.type, [...s.require].sort().join("+")].join("|")));
  // signals the current setups (as shipped) already take: a candidate only counts for the trades it ADDS
  const covered = new Set();
  for (const s of setups) if (!DISABLED[s.id]) for (const r of rec[s.id]) covered.add(r.m);
  const cands = [];
  for (const tr of TRIGGERS) {
    const ms = marks.filter((m) => triggerOk(m, tr));
    for (const e of ENTRIES) {
      const pool = ms.map((m) => ({ m, o: ent.get(m)[e] })).filter((x) => x.o);
      for (let a = 0; a < READS.length; a++) for (let b = a; b < READS.length; b++) {
        const req = a === b ? [READS[a]] : [READS[a], READS[b]];
        const hit = pool.filter((x) => req.every((r) => yes(x.m, r)));
        if (hit.length < 15) continue;
        const won = hit.filter((x) => x.o.v > 0).length, nd = new Set(hit.map((x) => x.m.d)).size;
        if (won / hit.length < 0.85 || nd < 5) continue;
        const id = [trigName(tr), e, [...req].sort().join("+")].join("|");
        const last10 = hit.slice(-10).filter((x) => x.o.v > 0).length;
        const add = hit.filter((x) => !covered.has(x.m)), addWon = add.filter((x) => x.o.v > 0).length;
        const sig = hit.map((x) => x.m.id).join(",");
        cands.push({ id, sig, tr: trigName(tr), e, req, n: hit.length, won, nd, avg: hit.reduce((s, x) => s + x.o.v, 0) / hit.length, last10, inBook: have.has(id), today: hit.filter((x) => x.m.d === day).length, add: add.length, addWon });
      }
    }
  }
  // keep the strongest, drop combos whose signals are a subset of a stronger listed one with the same trigger/entry
  cands.sort((x, y) => y.won / y.n - x.won / x.n || y.add - x.add || x.req.length - y.req.length);
  const seenSig = new Set(), fresh = [];
  for (const c of cands) { // only combos that add 3+ trades the current setups don't take; one per identical signal set
    if (c.inBook || c.add < 3 || seenSig.has(c.sig)) continue;
    seenSig.add(c.sig); fresh.push(c);
    if (fresh.length >= 8) break;
  }

  // ---------- write ----------
  const L = [];
  const lpnl = live.reduce((s, t) => s + t.pnl, 0), lwon = live.filter((t) => t.v > 0).length;
  const avg = days.slice(0, -1).reduce((s, d) => s + dayRet(d), 0) / Math.max(1, days.length - 1);
  const today = dayRet(day);
  const verdict = today > avg + 2 ? "BETTER than an average day" : today < avg - 2 ? "WORSE than an average day" : "about an average day";
  L.push(`## Vibe trader review · ${day}`, "");
  L.push(`**Verdict:** the rules made ${sgn(today)}% on today's bars, ${verdict} (average ${sgn(avg)}% over ${days.length - 1} earlier days).`);
  if (dayTempo[day] != null) L.push(`**Tempo:** SPY's 1-min bars ran ${dayTempo[day].toFixed(2)}x normal 9:45-1:00 (${tempoBin(dayTempo[day])}; normal = the 5 days before).`);
  L.push(`**Live:** ${live.length ? `${live.length} trade${live.length === 1 ? "" : "s"}, ${lwon} won, ${lpnl >= 0 ? "+" : ""}${usd(lpnl)}` : dry.length ? `dry run only (${dry.length} trades)` : "no live trades"} · **rules said:** ${model.length} trades, ${model.filter((t) => t.v > 0).length} won`);
  L.push("");
  L.push("### Live vs the rules");
  if (!model.length && !live.length) L.push("- No setup fired today.");
  for (const t of model) {
    const l = lk.get(key(t));
    if (l) { const slip = l.fill - t.px; L.push(`- ${t.t} ${t.setup}: rules ${sgn(t.ret)}% @ ${t.px.toFixed(2)} · live ${sgn(l.ret)}% @ ${l.fill} (fill ${slip >= 0 ? "+" : ""}${slip.toFixed(2)}${Math.abs(slip) >= 0.03 ? " ⚠️" : ""}) · ${l.why}`); }
    else L.push(`- ${t.t} ${t.setup}: rules ${sgn(t.ret)}% · **not traded live** (${live.length || rows.length ? skipOf(t) : "no live run"})`);
  }
  for (const l of live) if (!mk.has(key(l))) L.push(`- ${l.t} ${l.setup}: **live only** ${sgn(l.ret)}% @ ${l.fill} (${l.why}): the rules on the saved bars didn't take it`);
  L.push(...markTiming({ rows, marks: M.marks, day }));
  L.push(...trackedVariables({ M, rb, days, day, rows }));
  try { L.push(...edgeResearch({ M, files: upto, day, dayTempo })); } catch (e) { L.push("", `_Edge research failed: ${String(e.message).slice(0, 120)}_`); }
  L.push(...compounding({ st, M, days, day }));
  L.push(...seasons({ setups, rec, days, day, marks, dayTempo, dayRet }));
  L.push("", "### Setups on their own (every signal, all saved days)");
  L.push("| setup | trades | won | last 10 | today | flag |", "|---|---|---|---|---|---|");
  for (const s of setups) {
    const r = rec[s.id], w = r.filter((x) => x.win).length, l10 = r.slice(-10), w10 = l10.filter((x) => x.win).length, td = r.filter((x) => x.d === day);
    const flag = DISABLED[s.id] ? "off" : l10.length >= 10 && w10 / l10.length < 0.7 ? "⚠️ <70%: propose log only" : l10.length >= 10 && w10 / l10.length < 0.8 ? "⚠️ <80%: propose half size" : "ok";
    L.push(`| ${s.id} | ${r.length} | ${pct(w, r.length)}% | ${w10}/${l10.length} | ${td.length ? `${td.filter((x) => x.win).length}/${td.length}` : "–"} | ${flag} |`);
  }
  // setups split by tempo at the mark (every signal on its own, all saved days with 5 days before them)
  {
    const bins = ["slow", "normal", "fast"], cell = (a) => (a.length ? `${a.filter((x) => x.win).length}/${a.length}` : "–");
    L.push("", "### Tempo at the mark (every signal, all saved days)", "| setup | slow | normal | fast |", "|---|---|---|---|");
    for (const s of setups) { if (DISABLED[s.id]) continue; const r = rec[s.id].filter((x) => x.m.tempo != null); L.push(`| ${s.id} | ${bins.map((b) => cell(r.filter((x) => tempoBin(x.m.tempo) === b))).join(" | ")} |`); }
    const allr = setups.filter((s) => !DISABLED[s.id]).flatMap((s) => rec[s.id]).filter((x) => x.m.tempo != null);
    L.push(`| **all** | ${bins.map((b) => cell(allr.filter((x) => tempoBin(x.m.tempo) === b))).join(" | ")} |`);
    const dayList = days.filter((d) => dayTempo[d] != null).map((d) => `${d.slice(5)} ${dayTempo[d].toFixed(2)}x ${sgn(dayRet(d))}%`);
    L.push(`Days (tempo, the rules' result): ${dayList.join(" · ")}`);
  }
  L.push("", "### Weak spots today");
  const losers = [...model.filter((t) => t.v < 0)];
  if (losers.length) for (const t of losers) { const m = todayMarks.find((x) => x.t === t.t && x.row && (x.row.matched || []).includes(t.setup)); L.push(`- Loser ${t.t} ${t.setup} ${sgn(t.ret)}%${m ? ` · readings on: ${READS.filter((r) => yes(m, r)).join(", ")}` : ""}`); }
  else L.push("- No losers under the rules today.");
  if (skippedWinners.length) L.push(`- Winners skipped (a trade was open or the day had stopped): ${skippedWinners.join(", ")}`);
  const nf = rows.filter((r) => /not filled|can't afford/.test(r.skip || ""));
  if (nf.length) L.push(`- Entries that didn't fill / couldn't size live: ${nf.map((r) => `${r.time} ${r.matched}`).join(", ")}`);
  if (rows.length && Math.abs(rows.length - todayMarks.length) > 3) L.push(`- ⚠️ The live log has ${rows.length} marks, the replay ${todayMarks.length}: check the bot's mark reading.`);
  if (SHADOW.length) {
    L.push("", "### Log-only setups (never traded)");
    L.push("Promote with your OK after 85%+ won on 15+ new trades.");
    for (const sh of SHADOW) {
      // a candidate may list several triggers (one signal per minute and side when a dot and a pane arrow print together) and its own exit
      const trigs = sh.triggers || [sh.trigger], once = new Set();
      const s = { window: sh.window || rb.account.entry_window, exit: sh.exit || setups[0].exit, entry: { type: sh.entry } };
      const r = marks.filter((m) => trigs.some((t) => triggerOk(m, t)) && sh.require.every((a) => yes(m, a)) && !(sh.veto || []).some((a) => yes(m, a)))
        .filter((m) => { const k = `${m.d}|${m.t}|${m.s}`; if (once.has(k)) return false; once.add(k); return true; })
        .map((m) => ({ m, o: standalone(m, s) })).filter((x) => x.o);
      const nw = r.filter((x) => x.m.d >= sh.since), td = r.filter((x) => x.m.d === day);
      const W = (a) => a.filter((x) => x.o.v > 0).length;
      L.push(`- ${sh.name}: **new ${W(nw)}/${nw.length}**${nw.length >= 15 && W(nw) / nw.length >= 0.85 ? " ✅ ready to propose" : ""} · today ${td.length ? `${W(td)}/${td.length} (${td.map((x) => `${x.m.t} ${x.o.v > 0 ? "won" : (x.o.v * 100).toFixed(0) + "%"}`).join(", ")})` : "–"} · before ${sh.since}: ${W(r) - W(nw)}/${r.length - nw.length}`);
    }
  }
  try { L.push(...swingReport({ files: upto, day, sym: (process.env.VIBE_SYM || "SPY").toUpperCase(), versions: SWING })); } catch (e) { L.push("", `_Swing breaks failed: ${String(e.message).slice(0, 120)}_`); }
  L.push(...afternoon({ marks, rb, setups, day }));
  L.push("", "### Possible new setups (need your OK)");
  L.push("85%+ won on 15+ trades across 5+ days, scored on their own, adding 3+ trades the current setups don't take.");
  if (!fresh.length) L.push("- None today.");
  for (const c of fresh) L.push(`- ${c.tr} · ${c.req.join(" + ")} · ${c.e.replace(/_/g, " ")}: ${c.won}/${c.n} (${pct(c.won, c.n)}%), ${c.nd} days, avg ${sgn(c.avg * 100)}%, last 10 ${c.last10}/10 · adds ${c.add} trades (${c.addWon} won)${c.today ? ` · ${c.today} today` : ""}`);
  try { const X = exitReport({ marks, rb, setups, disabled: DISABLED, day, files: upto }); L.push(...X.lines); fs.writeFileSync(path.join(DIR, "exits_log.csv"), X.csv); } catch (e) { L.push("", `_Exit lab failed: ${String(e.message).slice(0, 120)}_`); }
  try { L.push(...bid8Report({ marks, rb, setups, disabled: DISABLED, day })); } catch (e) { L.push("", `_8% under failed: ${String(e.message).slice(0, 120)}_`); }
  try { L.push(...volTagReport({ marks, rb, setups, disabled: DISABLED, day, files: upto })); } catch (e) { L.push("", `_Volume tag failed: ${String(e.message).slice(0, 120)}_`); }
  try { L.push(...accountReport({ files: upto, rb, disabled: DISABLED })); } catch (e) { L.push("", `_Exit accounts failed: ${String(e.message).slice(0, 120)}_`); }
  try { L.push(...geometryReport({ marks, ent, files: upto, day, dir: DIR })); } catch (e) { L.push("", `_Scalp geometry failed: ${String(e.message).slice(0, 120)}_`); }
  L.push("", `_Model account (as shipped, $1,000 on ${days[0]}): ${usd(M.st.balance)} after ${M.trades.length} trades. Days replayed: ${days.length}._`);

  const out = path.join(DIR, "reviews");
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, `${day}.md`), L.join("\n") + "\n");
  fs.writeFileSync(path.join(out, `${day}.title`), `${verdict.split(" ")[0]} · rules ${sgn(today)}% · live ${live.length ? (lpnl >= 0 ? "+" : "") + usd(lpnl) : "none"}`);
  console.log(L.join("\n"));
}

// Compounding readout: daily growth ~ size x edge per trade x trades per day (Dec 2: the replay's 23.7%/day came out of 0.5 x 7.0% x 6.8).
// Live numbers (state.json, every live trade so far) next to the model's, what they project at each size, and the checks for more contracts.
function compounding({ st, M, days, day }) {
  const L = ["", "### Compounding (size × edge per trade × trades per day)"];
  const stats = (T, nDays) => {
    if (!T.length) return null;
    const w = T.filter((t) => t.v > 0), l = T.filter((t) => t.v <= 0), edge = T.reduce((a, t) => a + t.v, 0) / T.length;
    const mins = T.reduce((a, t) => a + (t.mins || 0) + 1, 0);
    return { n: T.length, won: w.length / T.length, win: w.length ? w.reduce((a, t) => a + t.v, 0) / w.length : 0, loss: l.length ? l.reduce((a, t) => a + t.v, 0) / l.length : 0,
      edge, perDay: T.length / nDays, minsDay: mins / nDays, perMin: edge / (mins / T.length) };
  };
  const liveAll = (st.trades || []).filter((t) => t.live && t.day <= day), liveDays = [...new Set(liveAll.map((t) => t.day))];
  const firstLive = liveDays[0] || day, liveSpan = days.filter((d) => d >= firstLive && d <= day).length || 1; // trading days since going live (days with no trade count)
  const Lv = stats(liveAll, liveSpan), Md = stats(M.trades, days.length), Td = stats(liveAll.filter((t) => t.day === day), 1);
  const pc = (x, d = 1) => (x >= 0 ? "+" : "") + (x * 100).toFixed(d) + "%";
  const row = (lab, x) => x ? `| ${lab} | ${x.n} | ${Math.round(x.won * 100)}% | ${pc(x.win)} / ${pc(x.loss)} | **${pc(x.edge, 2)}** | ${x.perDay.toFixed(1)} | ${Math.round(x.minsDay)} min | ${pc(x.perMin, 2)} |` : `| ${lab} | 0 | – | – | – | – | – | – |`;
  L.push("| | trades | won | avg win / loss | edge per trade | trades/day | money working/day | edge per minute |", "|---|---|---|---|---|---|---|---|");
  L.push(row("live, today", Td), row(`live, since ${firstLive} (${liveSpan} days)`, Lv), row(`model (rules on the same bars, ${days.length} days)`, Md));
  const proj = (x) => [0.25, 0.5, 0.75, 1].map((z) => { const g = z * x.edge * x.perDay; return `${z * 100}%: ${pc(g)}/day${g > 0 ? ` (doubles in ~${Math.max(1, Math.round(Math.log(2) / Math.log(1 + g)))} days)` : ""}`; }).join(" · ");
  if (Lv) L.push(`- Projected from the LIVE numbers (if the account were sized by %, no contract cap): ${proj(Lv)}`);
  if (Md) L.push(`- Projected from the model: ${proj(Md)}`);
  if (Lv && Md) L.push(`- Live edge is ${Md.edge ? Math.round((Lv.edge / Md.edge) * 100) : 0}% of the model's${Lv.n < 15 ? ` (only ${Lv.n} live trades so far: still noisy)` : ""}.`);
  // the checks for adding contracts (Dec 2 plan): 3 clean live days -> 2 contracts; 15+ live trades at 85%+ and ~$2,000 -> more
  const bal = st.balance || 0, clean = liveDays.length;
  // every day: the model (rules on that day's bars) next to live. Nov 3 - Dec 1 = the days the setups were picked on (in-sample); later days are forward.
  const PICKED_UNTIL = "2026-12-01";
  L.push("", "Every day, model vs live (1 contract per trade; edge = average per trade):", "| day | | model: trades · won · edge · $ | live: trades · won · edge · $ |", "|---|---|---|---|");
  const fmt = (T) => T.length ? `${T.length} · ${Math.round((T.filter((t) => t.v > 0).length / T.length) * 100)}% · ${pc(T.reduce((a, t) => a + t.v, 0) / T.length)} · ${T.reduce((a, t) => a + (t.pnl || 0), 0) >= 0 ? "+" : "−"}$${Math.abs(Math.round(T.reduce((a, t) => a + (t.pnl || 0), 0)))}` : "–";
  const M1 = M.one || null;
  for (const d of days) {
    const mt = (M1 ? M1.trades : M.trades).filter((t) => t.day === d), lt = liveAll.filter((t) => t.day === d);
    L.push(`| ${d.slice(5)} | ${d <= PICKED_UNTIL ? (lt.length ? "live (in-sample)" : "backtest") : "**forward**"} | ${fmt(mt)} | ${fmt(lt)} |`);
  }
  L.push(`- More contracts: live days ${clean}/3 for 2 contracts${clean >= 3 ? " ✅ (check slippage above is small)" : ""} · live trades ${Lv ? Lv.n : 0}/15 at ${Lv ? Math.round(Lv.won * 100) : 0}% won (need 85%+) · account $${Math.round(bal)} (≈$2,000 for 3+)`);
  return L;
}

// Afternoon (log-only, Dec 2): entries stop at 1:00 PM because the bot's setups lose after 1 (calls) or earn half (puts).
// Every 1:00-3:00 PM signal is scored here anyway, per setup and per trigger x reading combo, to catch afternoon scalps worth a setup.
function afternoon({ marks, rb, setups, day }) {
  const L = ["", "### Afternoon 1:00-3:00 PM (log-only, not traded)"], ex = setups[0].exit, PM = ["13:00", "15:00"];
  const days = [...new Set(marks.map((m) => m.d))].sort(), half = days[Math.floor(days.length / 2)], H1 = (d) => d < half;
  const W = (a) => a.filter((x) => x.o.v > 0).length, E = (a) => (a.length ? (a.reduce((s, x) => s + x.o.v, 0) / a.length) * 100 : 0);
  const f = (a) => `${W(a)}/${a.length}${a.length ? ` (${Math.round((W(a) / a.length) * 100)}%, ${E(a) >= 0 ? "+" : ""}${E(a).toFixed(1)}%)` : ""}`;
  L.push("| setup | all days | today |", "|---|---|---|");
  for (const s of setups) {
    const r = marks.filter((m) => triggerOk(m, s.trigger) && s.require.every((a) => yes(m, a))).map((m) => ({ m, o: standalone(m, { ...s, window: PM }) })).filter((x) => x.o);
    if (r.length) L.push(`| ${s.id} | ${f(r)} | ${f(r.filter((x) => x.m.d === day))} |`);
  }
  // combos: trigger x up to two readings x entry, 1-3 PM only: 85%+ on 10+ trades, 4+ days, 80%+ in both halves
  const out = [];
  for (const tr of TRIGGERS) {
    const ms = marks.filter((m) => triggerOk(m, tr));
    for (const e of ENTRIES) {
      const pool = ms.map((m) => ({ m, o: standalone(m, { entry: { type: e }, window: PM, exit: ex }) })).filter((x) => x.o);
      if (pool.length < 10) continue;
      for (let i = 0; i < READS.length; i++) for (let j = i; j < READS.length; j++) {
        const req = i === j ? [READS[i]] : [READS[i], READS[j]], hit = pool.filter((x) => req.every((a) => yes(x.m, a)));
        if (hit.length < 10 || W(hit) / hit.length < 0.85 || new Set(hit.map((x) => x.m.d)).size < 4) continue;
        const a = hit.filter((x) => H1(x.m.d)), b = hit.filter((x) => !H1(x.m.d));
        if (a.length < 3 || b.length < 3 || W(a) / a.length < 0.8 || W(b) / b.length < 0.8) continue;
        out.push({ name: `${trigName(tr)} · ${req.join(" + ")} · ${e.replace(/_/g, " ")}`, hit, sig: hit.map((x) => x.m.id).join() });
      }
    }
  }
  const seen = new Set(), uniq = out.sort((x, y) => W(y.hit) / y.hit.length - W(x.hit) / x.hit.length || y.hit.length - x.hit.length).filter((c) => (seen.has(c.sig) ? false : seen.add(c.sig)));
  L.push("", `Afternoon combos (85%+ on 10+ trades, 4+ days, 80%+ in both halves${half ? ` split at ${half}` : ""}): ${uniq.length ? "" : "none yet"}`);
  for (const c of uniq.slice(0, 8)) L.push(`- ${c.name}: ${f(c.hit)}, ${new Set(c.hit.map((x) => x.m.d)).size} days`);
  return L;
}

// Seasons (Dec 2): SPY runs in seasons. Each setup's record with real statistics, and whether its last 5 days differ from its own
// past by more than chance. Week by week, and each week's character (trend vs chop, tempo, which family led).
// Stats: win rate with a 95% Wilson range; edge per trade (mean of the % results) with a 95% range (t, n-1);
// break-even win rate from its own avg win / avg loss; P(edge > 0) = chance the true win rate beats break-even
// (Beta(wins+1, losses+1)); last 5 days vs the rest: Fisher's exact test on wins (two-sided p) and Welch's t on edge.
const ST = {
  wilson(w, n, z = 1.96) { if (!n) return [0, 1]; const p = w / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), h = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n)); return [(c - h) / d, (c + h) / d]; },
  mean: (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0),
  sd(a) { if (a.length < 2) return 0; const m = ST.mean(a); return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1)); },
  t975(df) { const T = [12.71, 4.30, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23, 2.20, 2.18, 2.16, 2.14, 2.13, 2.12, 2.11, 2.10, 2.09, 2.09]; return df < 1 ? Infinity : df <= 20 ? T[df - 1] : df <= 30 ? 2.05 : df <= 60 ? 2.01 : 1.98; },
  lnf(n) { let s = 0; for (let i = 2; i <= n; i++) s += Math.log(i); return s; },
  fisher(a, b, c, d) { // two-sided exact p for [[a,b],[c,d]]
    const n = a + b + c + d, r1 = a + b, c1 = a + c, pr = (x) => Math.exp(ST.lnf(r1) + ST.lnf(n - r1) + ST.lnf(c1) + ST.lnf(n - c1) - ST.lnf(n) - ST.lnf(x) - ST.lnf(r1 - x) - ST.lnf(c1 - x) - ST.lnf(n - r1 - c1 + x));
    const p0 = pr(a); let p = 0; for (let x = Math.max(0, r1 + c1 - n); x <= Math.min(r1, c1); x++) { const q = pr(x); if (q <= p0 * (1 + 1e-9)) p += q; } return Math.min(1, p);
  },
  welchP(a, b) { // two-sided p, normal approximation on Welch's t
    if (a.length < 2 || b.length < 2) return 1; const se = Math.sqrt(ST.sd(a) ** 2 / a.length + ST.sd(b) ** 2 / b.length); if (!se) return ST.mean(a) === ST.mean(b) ? 1 : 0;
    const z = Math.abs(ST.mean(a) - ST.mean(b)) / se, t = 1 / (1 + 0.2316419 * z), phi = Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI);
    return Math.min(1, 2 * phi * t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429)))));
  },
  pAbove(w, n, be) { // P(true win rate > be), Beta(w+1, n-w+1), numeric
    const a = w + 1, b = n - w + 1, N = 2000; let tot = 0, above = 0;
    for (let i = 1; i < N; i++) { const x = i / N, f = Math.exp((a - 1) * Math.log(x) + (b - 1) * Math.log(1 - x)); tot += f; if (x > be) above += f; } return above / tot;
  },
};
function seasons({ setups, rec, days, day, marks, dayTempo, dayRet }) {
  const L = ["", "### Seasons: each setup's statistics, and whether it's heating up or fading"];
  const monday = (d) => { const t = new Date(d + "T12:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const upto = days.filter((d) => d <= day), weeks = [...new Set(upto.map(monday))].sort().slice(-5), last5 = upto.slice(-5);
  const W = (a) => a.filter((x) => x.win).length, P = (x, d = 0) => (x * 100).toFixed(d) + "%", ep = (x) => (x >= 0 ? "+" : "") + (x * 100).toFixed(1) + "%";
  const stat = (a) => {
    const n = a.length, w = W(a), v = a.map((x) => x.v), m = ST.mean(v), h = n > 1 ? (ST.t975(n - 1) * ST.sd(v)) / Math.sqrt(n) : NaN;
    const wins = a.filter((x) => x.win).map((x) => x.v), losses = a.filter((x) => !x.win).map((x) => -x.v);
    const aw = wins.length ? ST.mean(wins) : 0.1, al = losses.length ? ST.mean(losses) : 0.25, be = al / (aw + al);
    return { n, w, wr: n ? w / n : 0, ci: ST.wilson(w, n), m, h, be, pEdge: n ? ST.pAbove(w, n, be) : 0 };
  };
  L.push("All saved days, every signal on the bot's exit (+10 / −25, 60 min):", "", "| setup | n | won (95% range) | edge per trade (95% range) | break-even | P(edge > 0) | last 5 days: won · edge | change vs before (p) | season |", "|---|---|---|---|---|---|---|---|---|");
  const tally = { heating: [], cooling: [], cold: [] };
  for (const s of setups) {
    if (DISABLED[s.id]) continue;
    const r = rec[s.id].filter((x) => x.d <= day), l5 = r.filter((x) => last5.includes(x.d)), pre = r.filter((x) => !last5.includes(x.d));
    const A = stat(r), F = stat(l5);
    const pW = l5.length && pre.length ? ST.fisher(W(l5), l5.length - W(l5), W(pre), pre.length - W(pre)) : 1, pE = ST.welchP(l5.map((x) => x.v), pre.map((x) => x.v)), p = Math.min(pW, pE);
    const diff = F.m - ST.mean(pre.map((x) => x.v)), down = diff < 0, sig = l5.length >= 3 && p < 0.1 && Math.abs(diff) >= 0.005; // identical records (e.g. 5/5 at +10% vs 16/16) are not a change
    const season = l5.length < 3 ? "quiet (under 3 trades)" : F.m < 0 && sig ? "🔴 cold" : sig && down ? "🟡 cooling" : sig && !down ? "🔥 heating" : down ? "🟢 steady (dip not significant)" : "🟢 steady";
    if (/cold/.test(season)) tally.cold.push(s.id); else if (/cooling/.test(season)) tally.cooling.push(s.id); else if (/heating/.test(season)) tally.heating.push(s.id);
    L.push(`| ${s.id}${s.added ? " (trend)" : ""} | ${A.n} | ${P(A.wr)} (${P(A.ci[0])}–${P(A.ci[1])}) | ${ep(A.m)} (${isNaN(A.h) ? "–" : `${ep(A.m - A.h)} to ${ep(A.m + A.h)}`}) | ${P(A.be)} | ${P(A.pEdge)} | ${l5.length ? `${W(l5)}/${l5.length} · ${ep(F.m)}` : "–"} | ${l5.length && pre.length ? `p=${p.toFixed(2)}` : "–"} | ${season} |`);
  }
  // all active setups together
  {
    const r = setups.filter((s) => !DISABLED[s.id]).flatMap((s) => rec[s.id].filter((x) => x.d <= day)), A = stat(r), l5 = r.filter((x) => last5.includes(x.d)), F = stat(l5), pre = r.filter((x) => !last5.includes(x.d));
    const p = Math.min(ST.fisher(W(l5), l5.length - W(l5), W(pre), pre.length - W(pre)), ST.welchP(l5.map((x) => x.v), pre.map((x) => x.v)));
    L.push(`| **all active** | ${A.n} | ${P(A.wr)} (${P(A.ci[0])}–${P(A.ci[1])}) | ${ep(A.m)} (${ep(A.m - A.h)} to ${ep(A.m + A.h)}) | ${P(A.be)} | ${P(A.pEdge)} | ${W(l5)}/${l5.length} · ${ep(F.m)} | p=${p.toFixed(2)} | |`);
  }
  // week by week (wins/trades and edge), and each week's character
  L.push("", `| setup | ${weeks.map((w) => "wk " + w.slice(5)).join(" | ")} |`, `|---|${weeks.map(() => "---").join("|")}|`);
  for (const s of setups) { if (DISABLED[s.id]) continue; const r = rec[s.id]; L.push(`| ${s.id} | ${weeks.map((w) => { const a = r.filter((x) => monday(x.d) === w && x.d <= day); return a.length ? `${W(a)}/${a.length} ${ep(ST.mean(a.map((x) => x.v)))}` : "–"; }).join(" | ")} |`); }
  const fam = (wk, trend) => setups.filter((s) => !DISABLED[s.id] && !!s.added === trend).flatMap((s) => rec[s.id].filter((x) => monday(x.d) === wk && x.d <= day));
  L.push("", "| week | model account (50% size) | tempo vs normal | marks in a trend | reversal setups | trend setups |", "|---|---|---|---|---|---|");
  for (const w of weeks) {
    const wd = upto.filter((d) => monday(d) === w), wm = marks.filter((m) => monday(m.d) === w && m.d <= day), tp = wd.map((d) => dayTempo[d]).filter((x) => x != null);
    const ret = wd.reduce((a, d) => a * (1 + (dayRet(d) || 0) / 100), 1) - 1, ts = wm.length ? wm.filter((m) => yes(m, "strong_trend") || yes(m, "trend_your_way")).length / wm.length : 0, rv = fam(w, false), tr = fam(w, true);
    const c = (a) => (a.length ? `${W(a)}/${a.length} ${ep(ST.mean(a.map((x) => x.v)))}` : "–");
    L.push(`| ${w.slice(5)} (${wd.length}d) | ${ep(ret)} | ${tp.length ? ST.mean(tp).toFixed(2) + "x" : "–"} | ${P(ts)} | ${c(rv)} | ${c(tr)} |`);
  }
  const say = (k, t) => (tally[k].length ? `${t}: ${tally[k].join(", ")}` : "");
  const line = [say("heating", "🔥 Heating"), say("cooling", "🟡 Cooling"), say("cold", "🔴 Cold")].filter(Boolean).join(" · ");
  L.push(line ? `- ${line}` : "- No setup's last 5 days differ from its own past by more than chance (p < 0.10).",
    "- _How to read: \"won (95% range)\" is where the true win rate likely sits given the sample; P(edge > 0) is the chance the true win rate beats that setup's break-even. A season tag needs 3+ trades in the last 5 days AND p < 0.10 vs its own past (Fisher exact on wins, Welch on edge); otherwise it's steady. Pop-ups: Possible new setups, Afternoon and Log-only below._");
  return L;
}

// MARK TIMING (Dec 2, user approved): the replay sees every mark the minute it prints, on the strike the saved bars give.
// Live, a mark can reach the bot minutes late (Dec 2: a 10:47 put pane arrow at 10:55, a 1:50 arrow at 2:02), and the bot only
// fetches the pane strikes nearest SPY's last close, so it can land on another strike (Dec 2 10:47: live 737 put, replay 738 put).
// Either one makes live and the rules trade different things. This lists every matched mark: minutes late (marks_log
// seen_late_min, logged from Dec 3) and the live vs replay contract, so a week of it can show whether late marks should be skipped.
function markTiming({ rows, marks, day }) {
  const side = (s) => (s === "C" ? "call" : "put");
  const rep = new Map(marks.filter((m) => m.d === day).map((m) => [[m.t, KIND[m.k], m.src || "", side(m.s)].join("|"), m]));
  const T = rows.filter((r) => r.matched).map((r) => {
    const m = rep.get([r.time, r.kind, r.chart || "", r.side].join("|"));
    const late = r.seen_late_min == null || r.seen_late_min === "" ? null : +r.seen_late_min;
    return { r, m, late, other: m ? m.sym !== r.contract : null };
  });
  if (!T.length) return [];
  const short = (s) => (s ? s.replace(/^SPY\d{6}/, "").replace(/^([CP])0*(\d+)000$/, (_, cp, k) => `${k}${cp === "C" ? "c" : "p"}`) : "?");
  const out = ["", "### Mark timing (live vs the saved bars)"];
  const logged = T.filter((x) => x.late != null);
  if (logged.length) out.push(`- ${logged.filter((x) => x.late >= 3).length} of ${logged.length} matched marks reached the bot 3+ min late · ${T.filter((x) => x.other).length} on a different strike than the replay${T.some((x) => !x.m) ? ` · ${T.filter((x) => !x.m).length} not in the replay at all` : ""}`);
  else out.push(`- Minutes late not logged on this day (starts Dec 3) · ${T.filter((x) => x.other).length} of ${T.length} matched marks on a different strike than the replay${T.some((x) => !x.m) ? ` · ${T.filter((x) => !x.m).length} not in the replay at all` : ""}`);
  for (const x of T) {
    if (!(x.late >= 3 || x.other || !x.m)) continue;
    out.push(`- ${x.r.time} ${x.r.kind}${x.r.chart ? " (" + x.r.chart + ")" : ""} ${x.r.side} · ${x.r.matched}${x.late >= 3 ? ` · ⏱ ${x.late} min late` : ""} · live ${short(x.r.contract)}${x.m ? (x.other ? ` vs replay ${short(x.m.sym)} ⚠️` : "") : " · replay: no such mark"}${x.r.taken ? " · traded" : ""}`);
  }
  return out;
}

// TRACKED VARIABLES (Dec 3, user: "keep tracking all variables"). Each line: all saved days · last 5 days · today.
//  1. Falling-price skip (live from Dec 3): green-close / dip-then-green signals whose price 1 min after the rule's close is 10%+
//     under the rule's price. The bot skips these live (ask 10%+ under); here every such signal is scored as if taken.
//  2. Slow tape: the 5 setups that lost in slow markets (Nov 30 - Dec 2) vs every other setup, when SPY ran under 0.8x normal.
//  3. Ratchet for winners (log-only): at +10% lock the stop at +10%, raise it 5% per 5% gained, 60 min. Replay on the rules'
//     trades (1-min bars, 1-point slip on the stop) and the bot's live shadow (ratchet_log.csv, judged on its own polled bids).
function trackedVariables({ M, rb, days, day, rows }) {
  const last5 = new Set(days.slice(-5)), out = ["", "### Tracked variables (log-only unless marked live)", "| variable | all days | last 5 days | today |", "|---|---|---|---|"];
  const cell = (a, f = (x) => x.v) => { if (!a.length) return "–"; const w = a.filter((x) => f(x) > 0).length, s = a.reduce((t, x) => t + f(x), 0); return `${w}/${a.length} · ${sgn(s, 0)}%`; };
  const row = (name, a, f) => out.push(`| ${name} | ${cell(a, f)} | ${cell(a.filter((x) => last5.has(x.d)), f)} | ${cell(a.filter((x) => x.d === day), f)} |`);
  const S5 = ["dot_put_runfg", "dot_call_curl", "put_pane_trend2", "spy_pane_put_strong", "dot_put_trend_fg"];
  const sig = [];
  for (const s of rb.setups) {
    if (s.id === "dot_put_stall") continue;
    for (const m of M.marks) {
      if (!triggerOk(m, s.trigger) || !s.require.every((a) => yes(m, a))) continue;
      const o = standalone(m, { ...s, window: rb.account.entry_window }); if (!o) continue;
      let gap = null;
      if (["first_green_close", "dip_then_green"].includes(s.entry.type) && o.i + 1 < m.P.c.length) gap = ((m.e * (1 + m.P.c[o.i + 1] / 1000)) / o.px - 1) * 100;
      sig.push({ s: s.id, d: m.d, v: o.v * 100, gap, tempo: m.tempo });
    }
  }
  const g = sig.filter((x) => x.gap != null);
  row("1 · falling 10%+ after the signal (skipped live)", g.filter((x) => x.gap <= -10));
  row("1 · same entries, not falling", g.filter((x) => x.gap > -10));
  const skips = rows.filter((r) => /price already \d+% under/.test(r.skip || "")).length;
  if (skips) out.push(`| 1 · live skips today | | | ${skips} |`);
  const slow = sig.filter((x) => x.tempo != null && x.tempo < 0.8);
  row("2 · slow tape: " + S5.join(", "), slow.filter((x) => S5.includes(x.s)));
  row("2 · slow tape: every other setup", slow.filter((x) => !S5.includes(x.s)));
  // 3. ratchet replay on the rules' trades
  const byId = new Map(M.marks.map((m) => [m.id, m]));
  const rat = (m, i, px) => {
    const P = m.P, e = m.e, pc = (a, j) => ((e * (1 + a[j] / 1000)) / px - 1) * 100; let best = -1e9, armed = false;
    const end = Math.min(P.h.length, i + 61);
    for (let j = i + 1; j < end; j++) { const st = armed ? 5 * Math.floor(best / 5) : -25; if (pc(P.l, j) <= st) return armed ? st - 1 : st; best = Math.max(best, pc(P.h, j)); if (best >= 10) armed = true; }
    return pc(P.c, end - 1);
  };
  const rt = M.trades.map((t) => { const m = byId.get(t.id); return m ? { d: t.day, v: t.ret, r: rat(m, t.start - m.tod, t.px) } : null; }).filter(Boolean);
  row("3 · ratchet replay: sell at +10% (now)", rt);
  row("3 · ratchet replay: lock +10%, then every 5%", rt, (x) => x.r);
  let live = [];
  try { live = readCsv(path.join(DIR, "ratchet_log.csv")).filter((r) => r.shadow_pct !== "" && r.shadow_pct != null).map((r) => ({ d: r.day, v: +r.real_pct || 0, r: +r.shadow_pct, armed: r.armed === "1" })); } catch {}
  if (live.length) {
    row("3 · live trades: real result", live);
    row("3 · live shadow: ratchet on the bot's own quotes", live, (x) => x.r);
    out.push(`- Ratchet shadow armed (bot saw the bid at +10%) on ${live.filter((x) => x.armed).length} of ${live.filter((x) => x.v > 0).length} live winners: a winner it didn't arm on is one a live ratchet could have turned into a loser.`);
  } else out.push("- Ratchet live shadow: no rows yet (logged from Dec 3).");
  out.push("_Cells: won/trades · sum of each trade's %. Slow = SPY's 1-min bars under 0.8x the 5 days before. Late marks and strike mismatches: Mark timing above._");
  return out;
}

// EDGE RESEARCH (Dec 3, user: "there's something to this, have to find the edge"), log-only. Every entry (one per minute and side,
// 10:01 AM - 3:00 PM), scored as if bought at the signal: big winner = +75% before -50% within the hour, big loser = -50% first.
//  1. Stable score: the 6 things that tilted toward big winners on SPY AND QQQ in BOTH halves of Nov 3 - Dec 2 (later in the day,
//     a wick your way, a high Vix Fix peak your side, small candle bodies, pane arrows, puts). 1 point each, cutoffs = thirds of the
//     days before today. Walk-forward on Nov: the top fifth roughly doubled the average trade going forward, not backward: a tilt, watch it.
//  2. Early cut: the same trades with "sell if it's down 20% in the first 5 minutes" (63% of those ended as big losers).
//  3. Day condition: tempo, range and trend vs how entries did, so setups can be judged by market condition.
function edgeResearch({ M, files, day, dayTempo }) {
  const feat = makeMeasurer(files), since = "2026-12-03";
  const E = [], seen = new Set();
  for (const m of M.marks) {
    const k = m.d + m.t + m.s; if (seen.has(k) || !(m.e > 0) || m.tod < 31 || m.tod >= 330 || !m.P || m.P.h.length < 5) continue; seen.add(k);
    let f = null; try { f = feat(m); } catch { f = null; } if (!f) continue;
    const n = Math.min(60, m.P.h.length), H = m.P.h.slice(0, n).map((v) => v / 10), Lo = m.P.l.slice(0, n).map((v) => v / 10), C = m.P.c.slice(0, n).map((v) => v / 10);
    let out = "none"; for (let j = 0; j < n; j++) { if (Lo[j] <= -50) { out = "BL"; break; } if (H[j] >= 75) { out = "BW"; break; } }
    E.push({ d: m.d, f, pane: m.k === "P", put: m.s === "P", out, H, Lo, C });
  }
  if (!E.length) return [];
  const prior = E.filter((e) => e.d < day), base = prior.length > 200 ? prior : E;
  const third = (k) => { const v = base.map((e) => e.f[k]).filter((x) => x != null).sort((a, b) => a - b); return [v[Math.floor(v.length / 3)], v[Math.floor((2 * v.length) / 3)]]; };
  const cut = { min_of_day: third("min_of_day"), spy_wick_your: third("spy_wick_your"), vf_peak: third("vf_peak"), spy_body_ratio: third("spy_body_ratio") };
  for (const e of E) e.score = (e.f.min_of_day >= cut.min_of_day[1]) + (e.f.spy_wick_your >= cut.spy_wick_your[1]) + (e.f.vf_peak >= cut.vf_peak[1]) + (e.f.spy_body_ratio <= cut.spy_body_ratio[0]) + e.pane + e.put;
  const run = (e, early) => { let best = -1e9, stop = -50; for (let j = 0; j < e.H.length; j++) { if (early && j < 5 && e.Lo[j] <= -20) return -20; if (e.Lo[j] <= stop) return stop; best = Math.max(best, e.H[j]); if (e.H[j] >= 150) return 150; if (best >= 50) stop = Math.max(stop, best - 20); } return Math.max(-50, e.C[e.C.length - 1] ?? 0); };
  const pc = (g, o) => (g.length ? Math.round((g.filter((e) => e.out === o).length / g.length) * 100) : 0);
  const cell = (g) => (g.length ? `${pc(g, "BW")}% / ${pc(g, "BL")}% (${g.length})` : "–");
  const tr = (g, early) => { if (!g.length) return "–"; const r = g.map((e) => run(e, early)); return `won ${Math.round((r.filter((v) => v > 0).length / r.length) * 100)}% · ${sgn(r.reduce((a, b) => a + b, 0) / r.length)}%`; };
  const sets = [["every entry", (e) => true], ["stable score 4+", (e) => e.score >= 4], ["stable score 0-1", (e) => e.score <= 1]];
  const W = (g) => [g, g.filter((e) => e.d >= since), g.filter((e) => e.d === day)];
  const L = ["", "### Edge research (log-only): big winners vs big losers", "Every entry 10:01-3:00 as if bought at the signal. Big winner = +75% before -50% within the hour; big loser = -50% first.", "", "| entries | all days: big win / big loss | since Dec 3 | today |", "|---|---|---|---|"];
  for (const [n, f] of sets) L.push(`| ${n} | ${W(E.filter(f)).map(cell).join(" | ")} |`);
  L.push("", "| traded: +150 / -50, trail 20 after +50 | all days | since Dec 3 | today |", "|---|---|---|---|");
  for (const [n, f] of sets.slice(0, 2)) for (const early of [false, true]) L.push(`| ${n}${early ? " · cut if down 20% in the first 5 min" : ""} | ${W(E.filter(f)).map((g) => tr(g, early)).join(" | ")} |`);
  // day condition
  const dayRow = (d) => { const f = files.find((x) => x.day === d); if (!f) return null; const B = JSON.parse(fs.readFileSync(f.file, "utf8")), o = +B.spy[0][1], c = +B.spy[B.spy.length - 1][4]; let hi = -1e9, lo = 1e9; for (const r of B.spy) { hi = Math.max(hi, +r[2]); lo = Math.min(lo, +r[3]); } const rng = ((hi - lo) / o) * 100, trend = Math.abs(c - o) / (hi - lo); return { d, tempo: dayTempo[d], rng, kind: trend > 0.5 ? (c > o ? "trend up" : "trend down") : "chop", g: E.filter((e) => e.d === d), t: M.trades.filter((t) => t.day === d) }; };
  const dd = [...new Set(E.map((e) => e.d))].sort().slice(-10).map(dayRow).filter(Boolean);
  L.push("", "| day | tempo | range | day type | entries: big win / big loss | the rules (+10/-25) |", "|---|---|---|---|---|---|");
  for (const r of dd) L.push(`| ${r.d.slice(5)} | ${r.tempo != null ? r.tempo.toFixed(2) + "x" : "–"} | ${r.rng.toFixed(2)}% | ${r.kind} | ${cell(r.g)} | ${r.t.length ? `${r.t.filter((t) => t.ret > 0).length}/${r.t.length}` : "–"} |`);
  L.push("_Stable score: 1 point each for later in the day, a wick your way, a high Vix Fix peak your side, small candle bodies (each vs the top or bottom third of earlier days), a pane arrow, a put. Day type: trend if the open-to-close move is over half the day's range._");
  return L;
}

function readCsv(f) {
  const txt = fs.readFileSync(f, "utf8").trim().split("\n"), H = splitCsv(txt[0]);
  return txt.slice(1).map((l) => { const v = splitCsv(l), o = {}; H.forEach((h, i) => (o[h] = v[i])); return o; });
}
function splitCsv(l) { const out = []; let cur = "", q = false; for (let i = 0; i < l.length; i++) { const ch = l[i]; if (q) { if (ch === '"' && l[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; } else if (ch === '"') q = true; else if (ch === ",") { out.push(cur); cur = ""; } else cur += ch; } out.push(cur); return out; }

if (require.main === module) { try { main(); } catch (e) { console.error(String(e.stack || e)); process.exit(1); } }
module.exports = { main };
