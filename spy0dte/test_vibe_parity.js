// Parity test for the vibe trader (required before it trades live).
// Runs the bot's OWN decision code (spy0dte/vibe/core.js: setup matching, entry timing, exits, day rules, sizing)
// and compares its trade list with the reference backtest (vibe/parity/rulebook_check.js, copied from the Trading Hub).
//
//   node spy0dte/test_vibe_parity.js                       # marks rebuilt from results/bars_*.json with build_day.js
//   node spy0dte/test_vibe_parity.js --marks marks.json    # the Edge Stress Test's own marks.json (all of Nov 3-30)
//
// A) DECISIONS  - core.js fed the reference's own readings (marks_itm.csv) on the same marks: must match trade for trade.
// B) READINGS   - the live mark + reading code (vibe/live.js, marks.js, vibe/readings.js) replayed minute by minute on the
//                 saved bars, using only bars that had closed by then; compared with marks_itm.csv mark by mark.
// C) LIVE PIPE  - B feeding core.js, exactly as vibebot.js runs it (dot_put_stall off), and with every setup on.
// Pass: A matches exactly; with the full marks.json also 87 trades and $20,890 within a few trades / 2%.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { VibeCore, loadRulebook } = require("./vibe/core");
const { LiveDay } = require("./vibe/live");

const ROOT = path.join(__dirname, "..");
const PAR = path.join(__dirname, "vibe", "parity");
const RB_FILE = path.join(__dirname, "vibe", "rulebook.json");
const CSV = path.join(PAR, "marks_itm.csv");
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : null; };
const usd = (x) => "$" + Math.round(x).toLocaleString("en-US");
const DISABLED_LIVE = { dot_put_stall: "off live (user's call, Dec 1)" }; // as vibebot.js ships; layer C also shows it switched on

// ---------- inputs ----------
// the repo's minute pulls (results/), plus days the repo doesn't have yet from vibe/parity/ (Nov 30: Robinhood's feed, see README)
function barsFiles() {
  const pick = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^bars_2026-1[12]-\d\d\.json$/.test(f)) : [];
  const repo = pick(path.join(ROOT, "results")), extra = pick(PAR).filter((f) => !repo.includes(f));
  return [...repo.map((f) => path.join(ROOT, "results", f)), ...extra.map((f) => path.join(PAR, f))].sort((a, b) => path.basename(a).localeCompare(path.basename(b)));
}
function buildMarks() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vibe-marks-"));
  let all = [];
  for (const f of barsFiles()) {
    const out = path.join(tmp, path.basename(f));
    execFileSync("node", [path.join(__dirname, "build_day.js"), f, out], { stdio: "pipe" });
    all = all.concat(JSON.parse(fs.readFileSync(out, "utf8")));
  }
  const file = path.join(tmp, "marks.json");
  fs.writeFileSync(file, JSON.stringify(all));
  return file;
}
function readCsv() {
  const rows = fs.readFileSync(CSV, "utf8").trim().split("\n"), H = rows[0].split(",");
  const R = {};
  for (const l of rows.slice(1)) {
    const v = l.split(","), o = {}; H.forEach((h, i) => (o[h] = v[i]));
    const d = o.date.slice(5).split("-").map(Number).join("/");
    const k = o.kind === "white dot" ? "D" : o.kind === "arrow" ? "A" : "P";
    R[[d, o.time, k, k === "P" ? o.chart : "", o.side === "call" ? "C" : "P"].join("|")] = o;
  }
  return { R, H };
}
const mdOf = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;
const isoOf = (md) => { const [a, b] = md.split("/").map(Number); return `2026-${String(a).padStart(2, "0")}-${String(b).padStart(2, "0")}`; };

// ---------- the reference ----------
function reference(marksFile) {
  const out = path.join(os.tmpdir(), "vibe-ref-" + process.pid + ".json");
  const txt = execFileSync("node", [path.join(PAR, "rulebook_check.js"), marksFile, CSV, RB_FILE, "11/3", out], { encoding: "utf8" });
  const head = txt.split("\n").find((l) => l.startsWith("ALL DAYS"));
  return { head, trades: JSON.parse(fs.readFileSync(out, "utf8")).trades };
}

// ---------- A: core.js on the reference's marks + readings ----------
function runA(M, R, disabled = {}) {
  const rb = loadRulebook(RB_FILE), st = { balance: 1000 }, trades = [];
  const core = new VibeCore({ rb, state: st, mode: "sim", disabled, log: (e, t) => e === "trade" && trades.push(t) });
  const days = [...new Set(M.map((m) => m.d))];
  for (const d of days) {
    core.newDay(isoOf(d));
    const ms = M.filter((m) => m.d === d).map((m) => {
      const r = R[[m.d, m.t, m.k, m.src || "", m.s].join("|")];
      const readings = {};
      if (r) for (const k of Object.keys(r)) readings[k] = r[k] === "1" ? 1 : 0;
      return { id: [m.d, m.t, m.k, m.src || "", m.s].join("|"), d: m.d, t: m.t, tod: m.tod, k: m.k, s: m.s, src: m.src || "", e: m.e, sym: "", P: { h: m.h, l: m.l, c: m.c, final: true }, readings, pending: {} };
    });
    for (let T = -1; T <= 400; T++) {
      for (const m of ms) if (m.tod - 1 === T) core.addMark(m); // a mark is known one core-minute before its tod (see core.js)
      core.step(T);
    }
  }
  return { st, trades: trades.map((t) => ({ ...t, d: mdOf(t.day) })) };
}

// ---------- B + C: the live pipeline on the saved bars ----------
function toPublicSpy(B) { return B.spy.map(([t, o, h, l, c, v]) => ({ timestamp: t.slice(0, 19) + t.slice(-6), open: o, high: h, low: l, close: c, volume: v })); }
function toPublicOpt(B, rows) {
  const off = B.spy[0][0].slice(-6), base = new Date(B.day + "T09:30:00" + off).getTime();
  return rows.map(([i, o, h, l, c]) => ({ i, timestamp: new Date(base + i * 60000 + Number(off.slice(0, 3)) * 3600000).toISOString().slice(0, 19) + off, open: o, high: h, low: l, close: c, volume: 1 }));
}
function runLive(disabled) {
  const rb = loadRulebook(RB_FILE), st = { balance: 1000 }, trades = [], marks = [];
  const core = new VibeCore({ rb, state: st, mode: "sim", disabled, log: (e, t) => e === "trade" && trades.push(t) });
  for (const f of barsFiles()) {
    const B = JSON.parse(fs.readFileSync(f, "utf8")), day = B.day;
    core.newDay(day);
    const spy = toPublicSpy(B), opt = {};
    for (const [sym, rows] of Object.entries(B.opt)) opt[sym] = toPublicOpt(B, rows);
    const ld = new LiveDay({ day, core, onMark: (vm) => marks.push(vm) });
    const osi = (cp, K) => "SPY" + day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10) + cp + String(K * 1000).padStart(8, "0");
    for (let b = 10; b <= 330; b++) { // after bar b closed (the live loop checks marks 9:40-3:00)
      const spyNow = spy.slice(0, b + 1), close = +spyNow[b].close;
      const upTo = (sym) => (opt[sym] ? opt[sym].filter((x) => x.i <= b) : null);
      const pane = {};
      for (const s of [osi("C", Math.floor(close) + 1), osi("P", Math.ceil(close) - 1)]) if (opt[s]) pane[s] = upTo(s);
      ld.onBar(b, spyNow, pane, upTo);
    }
    // finish open trades/watches on the rest of the day (no new marks after 3:00, like the live loop)
    for (let b = 331; b <= 389; b++) { const upTo = (sym) => (opt[sym] ? opt[sym].filter((x) => x.i <= b) : null); for (const vm of ld.dayMarks) if (ld.live(vm)) ld.path(vm, upTo(vm.sym)); for (const a of core.step(b - 1)) void a; }
  }
  return { st, trades: trades.map((t) => ({ ...t, d: mdOf(t.day) })), marks };
}

// ---------- compare ----------
const tkey = (t) => `${t.d} ${t.t} ${t.s || t.setup}`;
function diff(ref, mine) {
  const A = new Map(ref.map((t) => [tkey(t), t])), B = new Map(mine.map((t) => [tkey(t), t]));
  const only = (X, Y) => [...X.keys()].filter((k) => !Y.has(k));
  const changed = [...A.keys()].filter((k) => B.has(k)).filter((k) => { const a = A.get(k), b = B.get(k); return a.q !== b.q || Math.abs(a.ret - b.ret) > 0.05 || Math.abs(a.px - b.px) > 0.005; })
    .map((k) => `${k}: ref ${A.get(k).q}x @${A.get(k).px} ${A.get(k).ret}% / bot ${B.get(k).q}x @${B.get(k).px} ${B.get(k).ret}%`);
  return { refOnly: only(A, B), botOnly: only(B, A), changed };
}
const headline = (r, label) => { const W = r.trades.filter((t) => t.v > 0 || t.ret > 0).length; return `${label}: $1,000 -> ${usd(r.st ? r.st.balance : r.trades[r.trades.length - 1].eq)} · ${r.trades.length} trades · ${W} won (${Math.round((W / r.trades.length) * 100)}%)`; };
function showDiff(d) {
  const n = d.refOnly.length + d.botOnly.length + d.changed.length;
  if (!n) { console.log("   identical trade list"); return 0; }
  if (d.refOnly.length) console.log("   reference only: " + d.refOnly.join(", "));
  if (d.botOnly.length) console.log("   bot only:       " + d.botOnly.join(", "));
  if (d.changed.length) console.log("   different:      " + d.changed.join(" | "));
  return n;
}

function main() {
  const given = arg("--marks");
  const marksFile = given || buildMarks();
  const M = JSON.parse(fs.readFileSync(marksFile, "utf8"));
  const days = [...new Set(M.map((m) => m.d))];
  const { R, H } = readCsv();
  console.log(`Vibe trader parity · marks: ${given ? given : "rebuilt from results/bars_*.json"} · ${M.length} marks over ${days.length} days (${days[0]}-${days[days.length - 1]})\n`);

  const ref = reference(marksFile);
  console.log("REFERENCE (rulebook_check.js):  " + ref.head);

  const A = runA(M, R);
  console.log("\nA) DECISIONS · bot core on the reference's marks + readings");
  console.log("   " + headline(A, "bot"));
  const nA = showDiff(diff(ref.trades, A.trades));
  const A2 = runA(M, R, DISABLED_LIVE);
  console.log("   as it ships (dot_put_stall off): " + headline(A2, "bot"));

  let pass = nA === 0;
  if (days[0] === "11/3" && days[days.length - 1] === "11/30") {
    const eq = A.st.balance, ok = Math.abs(A.trades.length - 87) <= 3 && Math.abs(eq - 20890) / 20890 <= 0.02;
    console.log(`   full period check (87 trades, $20,890): ${ok ? "PASS" : "FAIL"}`);
    pass = pass && ok;
  } else console.log(`   (Nov 3-30 not covered; pass --marks <Edge Stress Test marks.json> for the $20,890 / 87-trade check)`);
  if (!given && barsFiles().some((f) => f.startsWith(PAR))) console.log("   note: Nov 30 bars are Robinhood's feed (vibe/parity/bars_2026-11-30.json); 134 of the 148 Nov 30 marks are identical to the Edge Stress Test's");

  if (process.argv.includes("--decisions-only")) { console.log("\n" + (pass ? "PASS" : "FAIL")); process.exit(pass ? 0 : 1); }

  // B) readings
  console.log("\nB) READINGS · live marks + readings replayed minute by minute vs marks_itm.csv");
  const C = runLive(DISABLED_LIVE);
  const live = new Map(C.marks.map((m) => [[mdOf(m.d), m.t, m.k, m.src || "", m.s].join("|"), m]));
  const csvDays = new Set(Object.keys(R).map((k) => k.split("|")[0]));
  const builtKeys = new Set(M.filter((m) => csvDays.has(m.d)).map((m) => [m.d, m.t, m.k, m.src || "", m.s].join("|")));
  const repoDays = new Set(C.marks.map((m) => mdOf(m.d)));
  const inScope = [...builtKeys].filter((k) => repoDays.has(k.split("|")[0]));
  const missing = inScope.filter((k) => !live.has(k)), late = inScope.filter((k) => live.has(k) && live.get(k).seenAt > live.get(k).tod);
  const extra = [...live.keys()].filter((k) => !builtKeys.has(k) && repoDays.has(k.split("|")[0]));
  console.log(`   marks: ${inScope.length} in the backtest · live found ${inScope.length - missing.length} · missed ${missing.length} · extra ${extra.length} · seen late ${late.length}`);
  if (missing.length) console.log("   missed: " + missing.slice(0, 12).join(", ") + (missing.length > 12 ? " ..." : ""));
  if (extra.length) console.log("   extra: " + extra.slice(0, 12).join(", ") + (extra.length > 12 ? " ..." : ""));
  const USED = ["vixfix_reversal", "reversal", "ran_hard", "stalled", "fg80", "shade_ok", "spy_30m_your_way", "two_charts", "pane_with"];
  const LOGGED = ["first_dots", "trend_your_way", "shade_your_way", "option_trend_your_way", "busy", "strong_trend", "shrinking", "first_of_kind", "dot_before", "near_extreme", "day_your_way", "big_move_day"];
  let badUsed = 0;
  for (const [label, fields] of [["used to trade", USED], ["logged only", LOGGED]]) {
    const parts = [];
    for (const f of fields) {
      let n = 0, bad = 0; const ex = [];
      for (const [k, r] of Object.entries(R)) { const m = live.get(k); if (!m || !repoDays.has(k.split("|")[0])) continue; n++; if (+r[f] !== +m.readings[f]) { bad++; if (ex.length < 3) ex.push(k); } }
      if (label === "used to trade") badUsed += bad;
      parts.push(`${f} ${n - bad}/${n}` + (bad ? ` (e.g. ${ex.join(", ")})` : ""));
    }
    console.log(`   ${label}: ` + parts.join(" · "));
  }

  // first_dots, mark by mark (white dots): live count vs the chart page's reading in marks_itm.csv
  {
    const rowsFD = [];
    for (const [k, r] of Object.entries(R)) { const m = live.get(k); if (!m || m.k !== "D" || !repoDays.has(k.split("|")[0])) continue; if (+r.first_dots !== +m.readings.first_dots) rowsFD.push(`${k.replace(/\|D\|\|/, " dot ")} (file ${r.first_dots === "" ? "blank" : r.first_dots}${r.has_reading === "0" ? ", page saved no reading" : ""} / live ${m.readings.first_dots})`); }
    const nD = Object.keys(R).filter((k) => k.split("|")[2] === "D" && live.has(k) && repoDays.has(k.split("|")[0])).length;
    console.log(`   first_dots on white dots: ${nD - rowsFD.length}/${nD} match` + (rowsFD.length ? ":\n     " + rowsFD.join("\n     ") : ""));
  }

  // C) the whole live pipeline
  console.log("\nC) LIVE PIPELINE · live marks + readings + bot core (what vibebot.js does), same days");
  const refDays = ref.trades.filter((t) => repoDays.has(t.d));
  const refScoped = given ? reference(buildMarks()) : ref; // the reference on the repo's days only
  console.log("   reference, same days: " + refScoped.head);
  console.log("   " + headline(C, "bot, as it ships (dot_put_stall off)"));
  const Aoff = given ? runA(JSON.parse(fs.readFileSync(buildMarks(), "utf8")), R, DISABLED_LIVE) : A2;
  console.log("   vs A with dot_put_stall off (same rules, the reference's readings):");
  showDiff(diff(Aoff.trades, C.trades));
  const Con = runLive({});
  const ds = (a) => { const s = a.filter((t) => t.setup === "dot_put_stall"); return `${s.length} trades, ${s.filter((t) => t.ret > 0).length} won`; };
  console.log("   with dot_put_stall ON (live first_dots): " + headline(Con, "bot") + ` · dot_put_stall ${ds(Con.trades)} (reference: ${ds(ref.trades.map((t) => ({ ...t, setup: t.s })))})`);
  if (arg("--dump")) fs.writeFileSync(arg("--dump"), JSON.stringify({ ref: ref.trades, live: C.trades }));
  void refDays; void H;

  console.log(`\n${pass ? "PASS" : "FAIL"}: decisions ${nA === 0 ? "match the reference trade for trade" : "differ from the reference"}` + (badUsed ? ` · ${badUsed} live reading mismatches on trade fields (listed above)` : " · live readings match on every trade field"));
  process.exit(pass ? 0 : 1);
}
main();
