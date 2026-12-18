// BIAS GATE BACKTEST (Dec 18, user: "check it for all days from Nov 3rd to see if it kept the losers out and helped win rate").
//   node spy0dte/vibe/backtest_gate.js [--out file.md]
// Part 1  Nov 3-30: the bot's own decision core (core.js) on the reference marks + readings (exactly test_vibe_parity.js layer A),
//         run twice: without the gate, and with the gate fed by the dealer map / flow / VWAP / skew rebuilt for that minute.
//         Knock-on effects are included (a blocked trade frees the account for the next setup).
// Part 2  Dec 1-17: the trades the vibe bots actually logged (live + paper), gate checked at each entry minute.
// The dealer map is rebuilt from the SAVED option bars (results/bars_*.json, spy0dte/vibe/bars/*.json): last trade price as the mid,
// cumulative volume as the weight, about 7-15 strikes a side (the live dashboard / recorder use the full chain, +-30 strikes).
// So this is an approximation of what the gate would have seen live. Uses only bars closed before the entry minute.
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { VibeCore, loadRulebook } = require("./core");
const GF = require("./gfgamma");
const BIAS = require("./bias");

const ROOT = path.join(__dirname, "..", "..");
const PAR = path.join(__dirname, "parity");
const RB_FILE = path.join(__dirname, "rulebook.json");
const isoOf = (md) => { const [a, b] = md.split("/").map(Number); return `2026-${String(a).padStart(2, "0")}-${String(b).padStart(2, "0")}`; };
const mdOf = (iso) => `${+iso.slice(5, 7)}/${+iso.slice(8, 10)}`;

// ---------- saved bars, both sources, merged per day ----------
const DAYS = {};
function minOf(t) { if (typeof t === "number") return t < 2000 ? t : t > 1e9 ? Math.round(((t - 5 * 3600) % 86400) / 60) - 570 : null; const s = String(t); return (+s.slice(11, 13)) * 60 + +s.slice(14, 16) - 570; }
const hasVol = (bars) => bars && bars.some((b) => b.v > 0);
function loadBars(file) {
  const j0 = JSON.parse(fs.readFileSync(file, "utf8"));
  const j = j0.opts ? { day: j0.day, spy: j0.und, opt: j0.opts } : j0; // the dashboard's replay files: {root, day, und, opts}
  const d = j.day, D = (DAYS[d] = DAYS[d] || { spy: null, opt: {} });
  if (!D.spy && j.spy && j.spy.length) D.spy = j.spy.map((b) => (Array.isArray(b) ? { m: minOf(b[0]), o: +b[1], h: +b[2], l: +b[3], c: +b[4], v: +b[5] || 0 } : { m: minOf(b.timestamp), o: +b.open, h: +b.high, l: +b.low, c: +b.close, v: +b.volume || 0 })).filter((b) => b.m != null && b.m >= 0);
  for (const [sym, bars] of Object.entries(j.opt || {})) {
    const nb = bars.map((b) => (Array.isArray(b) ? { m: minOf(b[0]), c: +b[4], v: +b[5] || 0 } : { m: minOf(b.timestamp), c: +b.close, v: +b.volume || 0 })).filter((b) => b.m != null && b.m >= 0).sort((a, b) => a.m - b.m);
    const old = D.opt[sym]; // keep the copy with volume (results/ bars have none), else the longer one
    if (!old || (hasVol(nb) && !hasVol(old)) || (hasVol(nb) === hasVol(old) && nb.length > old.length)) D.opt[sym] = nb;
  }
}
for (const dir of [path.join(ROOT, "results"), path.join(__dirname, "bars"), PAR]) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) if (/^bars_2026-1[12]-\d\d\.json$/.test(f)) loadBars(path.join(dir, f));
}
// option volume for Nov 3 - Dec 4: the user's dashboard replay files (DASH_REPLAY=<folder with SPY_YYYY-MM-DD.json>); results/ has no volume
if (process.env.DASH_REPLAY && fs.existsSync(process.env.DASH_REPLAY)) for (const f of fs.readdirSync(process.env.DASH_REPLAY)) if (/^SPY_2026-1[12]-\d\d\.json$/.test(f)) loadBars(path.join(process.env.DASH_REPLAY, f));
const VOLDAYS = Object.keys(DAYS).filter((d) => Object.values(DAYS[d].opt).some(hasVol)).sort();

// ---------- the chain as it stood at minute M (bars with m < M only) ----------
const T0 = (day, M) => GF.yearsTo(day, Date.parse(`${day}T09:30:00-05:00`) + M * 60e3);
function chainAt(day, M) {
  const D = DAYS[day]; if (!D || !D.spy) return null;
  const sb = D.spy.filter((b) => b.m < M); if (!sb.length) return null;
  const spot = sb[sb.length - 1].c, T = T0(day, M), rows = [];
  for (const [sym, bars] of Object.entries(D.opt)) {
    if (sym.slice(3, 9) !== day.slice(2).replace(/-/g, "")) continue; // 0DTE only
    const k = +sym.slice(-8) / 1000, type = sym[9] === "C" ? "call" : "put";
    let last = null, vol = 0; for (const b of bars) { if (b.m >= M) break; last = b.c; vol += b.v; }
    if (last == null || Math.abs(k - spot) > 30) continue;
    rows.push({ sym, k, type, bid: 0, ask: 0, mid: last, last, vol, oi: 0 });
  }
  return { spot, T, rows, spyBars: sb };
}
function skew25(rows, spot, T) {
  let c25 = null, p25 = null;
  for (const r of rows) {
    const iv = GF.solveIV(spot, r.k, T, r.mid, r.type === "call"); if (!iv) continue;
    const sd = iv * Math.sqrt(T), d1 = (Math.log(spot / r.k) + 0.5 * sd * sd) / sd, delta = r.type === "call" ? GF.ncdf(d1) : GF.ncdf(d1) - 1;
    if (r.type === "call" && (!c25 || Math.abs(delta - 0.25) < Math.abs(c25.d - 0.25))) c25 = { d: delta, iv };
    if (r.type === "put" && (!p25 || Math.abs(delta + 0.25) < Math.abs(p25.d + 0.25))) p25 = { d: delta, iv };
  }
  return c25 && p25 && Math.abs(c25.d - 0.25) < 0.15 && Math.abs(p25.d + 0.25) < 0.15 ? p25.iv - c25.iv : null;
}
const cache = new Map();
function biasAt(day, M) {
  const key = day + "|" + M; if (cache.has(key)) return cache.get(key);
  let out = null;
  const now = chainAt(day, M);
  if (now && now.rows.length >= 6) {
    const map = GF.buildMap(now.rows, now.spot, now.T, { weight: "vol" });
    // premium flow over the last 15 minutes: volume traded x price x 100, per side, strikes within 30
    let callPrem = 0, putPrem = 0; const D = DAYS[day];
    for (const r of now.rows) for (const b of D.opt[r.sym]) { if (b.m >= M) break; if (b.m >= M - 15) { if (r.type === "call") callPrem += b.v * b.c * 100; else putPrem += b.v * b.c * 100; } }
    const before = chainAt(day, M - 15), sNow = skew25(now.rows, now.spot, now.T), sThen = before ? skew25(before.rows, before.spot, before.T) : null;
    const view = { spot: now.spot, regime: map.regime, magnet: map.magnet, floor: map.floor, ceiling: map.ceiling, flip: map.flip, callPrem: M >= 20 ? callPrem : null, putPrem: M >= 20 ? putPrem : null, skewChg: sNow != null && sThen != null ? sNow - sThen : null };
    const spyBars = now.spyBars.map((b) => ({ high: b.h, low: b.l, close: b.c, volume: b.v }));
    out = BIAS.bias({ spot: now.spot, spyBars, chain: { view: () => view } });
    out.strikes = now.rows.length / 2;
  }
  cache.set(key, out); return out;
}

// ---------- part 1: the core on the reference marks, gate off vs on ----------
function buildMarks() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "gate-marks-")); let all = [];
  const files = fs.readdirSync(path.join(ROOT, "results")).filter((f) => /^bars_2026-1[12]-\d\d\.json$/.test(f)).map((f) => path.join(ROOT, "results", f));
  for (const f of fs.readdirSync(PAR).filter((f) => /^bars_2026-1[12]-\d\d\.json$/.test(f))) if (!files.some((x) => path.basename(x) === f)) files.push(path.join(PAR, f));
  for (const f of files.sort()) { const out = path.join(tmp, path.basename(f)); execFileSync("node", [path.join(__dirname, "..", "build_day.js"), f, out], { stdio: "pipe" }); all = all.concat(JSON.parse(fs.readFileSync(out, "utf8"))); }
  return all;
}
function readCsv() {
  const rows = fs.readFileSync(path.join(PAR, "marks_itm.csv"), "utf8").trim().split("\n"), H = rows[0].split(","), R = {};
  for (const l of rows.slice(1)) { const v = l.split(","), o = {}; H.forEach((h, i) => (o[h] = v[i])); const d = o.date.slice(5).split("-").map(Number).join("/"); const k = o.kind === "white dot" ? "D" : o.kind === "arrow" ? "A" : "P"; R[[d, o.time, k, k === "P" ? o.chart : "", o.side === "call" ? "C" : "P"].join("|")] = o; }
  return R;
}
function run(M, R, gateOn, disabled) {
  const rb = loadRulebook(RB_FILE), st = { balance: 1000 }, trades = [], blocked = [];
  const gate = gateOn ? (w) => {
    const day = isoOf(w.m.d), b = biasAt(day, w.start); if (!b) return null;
    const why = BIAS.against(b, w.m.s === "C" ? "call" : "put");
    if (why) blocked.push({ d: w.m.d, t: w.m.t, setup: w.s.id, side: w.m.s === "C" ? "call" : "put", start: w.start, why, b });
    return why;
  } : null;
  const core = new VibeCore({ rb, state: st, mode: "sim", disabled, gate, log: (e, t) => e === "trade" && trades.push(t) });
  const days = [...new Set(M.map((m) => m.d))];
  for (const d of days) {
    core.newDay(isoOf(d));
    const ms = M.filter((m) => m.d === d).map((m) => { const r = R[[m.d, m.t, m.k, m.src || "", m.s].join("|")], readings = {}; if (r) for (const k of Object.keys(r)) readings[k] = r[k] === "1" ? 1 : 0;
      return { id: [m.d, m.t, m.k, m.src || "", m.s].join("|"), d: m.d, t: m.t, tod: m.tod, k: m.k, s: m.s, src: m.src || "", e: m.e, sym: "", P: { h: m.h, l: m.l, c: m.c, final: true }, readings, pending: {} }; });
    for (let T = -1; T <= 400; T++) { for (const m of ms) if (m.tod - 1 === T) core.addMark(m); core.step(T); }
  }
  return { st, trades, blocked };
}

const usd = (x) => (x < 0 ? "−$" : "$") + Math.abs(Math.round(x)).toLocaleString("en-US");
const pct = (a, b) => (b ? Math.round((100 * a) / b) : 0) + "%";
const won = (t) => (t.ret != null ? t.ret > 0 : t.pnl > 0);
function stats(T) { const W = T.filter(won).length, L = T.length - W, sumRet = T.reduce((a, t) => a + (+t.ret || 0), 0); return { n: T.length, W, L, wr: pct(W, T.length), sumRet: Math.round(sumRet * 10) / 10, avg: T.length ? Math.round((sumRet / T.length) * 10) / 10 : 0 }; }

function main() {
  const out = [];
  const P = (s = "") => { out.push(s); console.log(s); };
  const M = buildMarks(), R = readCsv(), DIS = require("./settings").DISABLED || {};
  P(`# Bias gate backtest · ${new Date().toISOString().slice(0, 10)}`);
  P("");
  P("Gate: refuse a put when 3+ of 4 signs are bullish (dealer magnet in long gamma, 15-min premium flow ≥2×, above a rising VWAP, 25-delta skew falling); refuse a call when 3+ are bearish.");
  P("Dealer map rebuilt from the saved option bars (≈7–15 strikes a side, last trade as price, volume weight): an approximation of the live gate.");
  P(`Days with option volume (needed for the dealer map and flow): ${VOLDAYS.length} (${VOLDAYS[0]} – ${VOLDAYS[VOLDAYS.length - 1]}).`);
  P("");
  for (const [label, dis] of [["Rulebook as it ships today (16 setups off)", DIS], ["Every setup on", {}]]) {
    const A = run(M, R, false, dis), B = run(M, R, true, dis);
    const key = (t) => `${t.day} ${t.t} ${t.setup}`, kb = new Set(B.trades.map(key)), ka = new Set(A.trades.map(key));
    const gone = A.trades.filter((t) => !kb.has(key(t))), added = B.trades.filter((t) => !ka.has(key(t)));
    const sa = stats(A.trades), sb = stats(B.trades), sg = stats(gone);
    P(`## Part 1 · Nov 3–30 · ${label}`);
    P("");
    P("| | trades | won | lost | win rate | sum of trade % | avg % | $1,000 grows to |");
    P("|---|---|---|---|---|---|---|---|");
    P(`| without gate | ${sa.n} | ${sa.W} | ${sa.L} | ${sa.wr} | ${sa.sumRet}% | ${sa.avg}% | ${usd(A.st.balance)} |`);
    P(`| **with gate** | ${sb.n} | ${sb.W} | ${sb.L} | **${sb.wr}** | ${sb.sumRet}% | ${sb.avg}% | **${usd(B.st.balance)}** |`);
    P("");
    P(`Trades the gate removed: ${sg.n} (${sg.L} losers, ${sg.W} winners, sum ${sg.sumRet}%). New trades it let in (account freed): ${added.length}${added.length ? " (" + stats(added).W + " won, sum " + stats(added).sumRet + "%)" : ""}.`);
    P("");
    if (gone.length) {
      P("| day | time | setup | result | gate's reason |"); P("|---|---|---|---|---|");
      for (const t of gone) { const b = B.blocked.find((x) => isoOf(x.d) === t.day && x.setup === t.setup && x.t === t.m) || B.blocked.find((x) => isoOf(x.d) === t.day && x.setup === t.setup);
        P(`| ${t.day.slice(5)} | ${t.t} | ${t.setup} | ${t.ret > 0 ? "+" : ""}${t.ret}% | ${b ? b.why.replace("dealer positioning against ", "") : ""} |`); }
      P("");
    }
    if (added.length) { P("Let in: " + added.map((t) => `${t.day.slice(5)} ${t.t} ${t.setup} ${t.ret > 0 ? "+" : ""}${t.ret}%`).join(" · ")); P(""); }
  }

  // ---------- part 2: Dec trades the bots logged ----------
  const pkg = process.env.ALL_TRADES || "";
  const rows = [];
  const addCsv = (f, bot) => { if (!fs.existsSync(f)) return; const L = fs.readFileSync(f, "utf8").trim().split("\n"), H = L[0].split(","); for (const l of L.slice(1)) { const v = l.split(","), o = {}; H.forEach((h, i) => (o[h] = v[i])); o.bot = bot; rows.push(o); } };
  addCsv(path.join(__dirname, "trades.csv"), "SPY Robinhood");
  addCsv(path.join(__dirname, "..", "vibe_spy_pub", "trades.csv"), "SPY Public");
  if (pkg && fs.existsSync(pkg)) { const L = fs.readFileSync(pkg, "utf8").trim().split("\n"), H = L[0].split(","); for (const l of L.slice(1)) { const v = l.split(","), o = {}; H.forEach((h, i) => (o[h] = v[i])); if (o.day >= "2026-12-17" && o.bot.startsWith("Vibe")) rows.push({ day: o.day, time: o.entry_time, setup: o.setup, sym: o.contract, result_pct: o.result_pct, pnl: o.pnl_usd, live: o.mode === "live" ? "yes" : "no", bot: o.bot.includes("Public") ? "SPY Public" : "SPY Robinhood" }); } }
  const T2 = [];
  for (const r of rows) {
    if (r.day < "2026-12-01") continue;
    let [h, m] = r.time.split(":").map(Number); if (h < 8) h += 12; const Mi = h * 60 + m - 570;
    const side = /\d{6}C\d{8}$/.test(r.sym) ? "call" : "put", b = DAYS[r.day] ? biasAt(r.day, Mi) : null;
    T2.push({ ...r, side, ret: +r.result_pct, pnl: +r.pnl, b, why: b ? BIAS.against(b, side) : null, nodata: !b });
  }
  const have = T2.filter((t) => !t.nodata), blk = have.filter((t) => t.why), kept = have.filter((t) => !t.why);
  const sp = (T) => { const s = stats(T); return `${s.n} trades · ${s.W} won / ${s.L} lost (${s.wr}) · ${usd(T.reduce((a, t) => a + (t.pnl || 0), 0))}`; };
  P("## Part 2 · Dec 1–17 · trades the vibe bots logged (live and paper)");
  P("");
  P(`Checked: ${have.length} of ${T2.length} trades (${T2.length - have.length} have no saved option bars for that day: ${[...new Set(T2.filter((t) => t.nodata).map((t) => t.day))].join(", ") || "none"}).`);
  P("");
  P("| | result |"); P("|---|---|");
  P(`| all checked trades | ${sp(have)} |`);
  P(`| **gate would have blocked** | ${sp(blk)} |`);
  P(`| **gate would have kept** | ${sp(kept)} |`);
  P("");
  if (blk.length) { P("| day | time | bot | setup | side | result | $ | reason |"); P("|---|---|---|---|---|---|---|---|"); for (const t of blk) P(`| ${t.day.slice(5)} | ${t.time} | ${t.bot}${t.live === "yes" ? "" : " (paper)"} | ${t.setup} | ${t.side} | ${t.ret}% | ${usd(t.pnl)} | ${t.why.replace("dealer positioning against ", "")} |`); P(""); }
  const big = have.filter((t) => !t.why && t.pnl < 0).sort((a, b) => a.pnl - b.pnl).slice(0, 8);
  if (big.length) { P("Losers the gate would NOT have stopped (signs at entry):"); P(""); for (const t of big) P(`- ${t.day.slice(5)} ${t.time} ${t.setup} (${t.side}) ${usd(t.pnl)}: bull ${t.b.bull} / bear ${t.b.bear} of ${t.b.have} · ${Object.entries(t.b.signs).map(([k, v]) => `${k} ${v == null ? "n/a" : v > 0 ? "+" : v < 0 ? "−" : "0"}`).join(", ")}`); P(""); }
  const o = process.argv.indexOf("--out"); if (o > 0) fs.writeFileSync(process.argv[o + 1], out.join("\n") + "\n");
}
main();
