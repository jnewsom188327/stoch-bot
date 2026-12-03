// Replays saved days through the live pipeline (vibe/live.js + vibe/core.js), minute by minute, using only bars that had closed.
// Used by test_vibe_parity.js (layers B and C) and review.js (the daily review). Same code the bot runs live.
const fs = require("fs");
const path = require("path");
const { VibeCore, loadRulebook } = require("./core");
const { LiveDay } = require("./live");

const ROOT = path.join(__dirname, "..", "..");
// VIBE_SYM=QQQ VIBE_DIR=vibe_qqq (Dec 3): replay the QQQ bot from spy0dte/vibe_qqq/bars (Public, Dec 3 on) and results/qqq (Nov 3 - Dec 1).
const SYM = (process.env.VIBE_SYM || "SPY").toUpperCase();
const SRC = SYM === "SPY" ? [ // where a day's bars can be; the first one that has the day wins
  path.join(__dirname, "bars"),          // spy0dte/vibe/bars: Public's feed, saved by pull_bars.js after each close (Dec 1 on)
  path.join(ROOT, "results"),            // the repo's old Alpaca pulls (Nov 3-25)
  path.join(__dirname, "parity"),        // Nov 30 from Robinhood's feed (parity check)
] : [path.join(__dirname, "..", process.env.VIBE_DIR || "vibe_" + SYM.toLowerCase(), "bars"), path.join(ROOT, "results", SYM.toLowerCase())];

function dayFiles({ from = null, to = null } = {}) {
  const seen = new Map();
  for (const dir of SRC) {
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^bars_(\d{4}-\d\d-\d\d)\.json$/);
      if (!m || seen.has(m[1]) || m[1] < "2026-11-03") continue;
      if ((from && m[1] < from) || (to && m[1] > to)) continue;
      seen.set(m[1], path.join(dir, f));
    }
  }
  return [...seen.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([day, file]) => ({ day, file }));
}

function toPublicSpy(B) { return B.spy.map(([t, o, h, l, c, v]) => ({ timestamp: t.slice(0, 19) + t.slice(-6), open: o, high: h, low: l, close: c, volume: v })); }
function toPublicOpt(B, rows) {
  const off = B.spy[0][0].slice(-6), base = new Date(B.day + "T09:30:00" + off).getTime();
  return rows.map(([i, o, h, l, c, v]) => ({ i, timestamp: new Date(base + i * 60000 + Number(off.slice(0, 3)) * 3600000).toISOString().slice(0, 19) + off, open: o, high: h, low: l, close: c, volume: v == null ? 1 : Math.max(1, +v) }));
}

/** replay one day's bars B through core (newDay already called). Returns the day's marks (with readings and, if full, final paths). */
function replayDay(B, core, { full = false, onAction = () => {}, LiveDayClass = LiveDay } = {}) {
  const day = B.day, spy = toPublicSpy(B), opt = {};
  for (const [sym, rows] of Object.entries(B.opt)) opt[sym] = toPublicOpt(B, rows);
  const marks = [];
  const ld = new LiveDayClass({ day, core, root: SYM, onMark: (vm, row) => { vm.row = row; marks.push(vm); }, onAction });
  const osi = (cp, K) => SYM + day.slice(2, 4) + day.slice(5, 7) + day.slice(8, 10) + cp + String(K * 1000).padStart(8, "0");
  const last = spy.length - 1;
  for (let b = 10; b <= Math.min(330, last); b++) { // after bar b closed (the live loop reads marks 9:40-3:00)
    const spyNow = spy.slice(0, b + 1), close = +spyNow[b].close;
    const upTo = (sym) => (opt[sym] ? opt[sym].filter((x) => x.i <= b) : null);
    const pane = {};
    for (const s of [osi("C", Math.floor(close) + 1), osi("P", Math.ceil(close) - 1)]) if (opt[s]) pane[s] = upTo(s);
    ld.onBar(b, spyNow, pane, upTo);
  }
  for (let b = 331; b <= last; b++) { // finish open trades / watches (no new marks after 3:00)
    const upTo = (sym) => (opt[sym] ? opt[sym].filter((x) => x.i <= b) : null);
    for (const vm of ld.dayMarks) if (ld.live(vm)) ld.path(vm, upTo(vm.sym));
    for (const a of core.step(b - 1)) onAction(a, b - 1);
  }
  if (full) { // every mark's whole path (150 min after its first bar, like build_day.js), for standalone scoring
    for (const vm of marks) {
      ld.path(vm, opt[vm.sym]);
      const t = vm.P.t || [];
      if (t.length) { const keep = t.filter((x) => x <= t[0] + 150 * 60).length; for (const k of ["h", "l", "c", "t"]) vm.P[k] = vm.P[k].slice(0, keep); }
      vm.P.final = true;
    }
  }
  return marks;
}

/** run days through one account. disabled: { setup: why }. Returns { st, trades, marks } */
function runReplay({ disabled = {}, files = dayFiles(), full = false, rb = loadRulebook(), maxContracts = Infinity, maxOpen = 1 } = {}) {
  const st = { balance: 1000 }, trades = [], marks = [];
  const core = new VibeCore({ rb, state: st, mode: "sim", disabled, maxContracts, maxOpen, log: (e, t) => e === "trade" && trades.push(t) });
  for (const { file } of files) {
    const B = JSON.parse(fs.readFileSync(file, "utf8"));
    core.newDay(B.day);
    marks.push(...replayDay(B, core, { full }));
  }
  return { st, trades, marks };
}

module.exports = { dayFiles, replayDay, runReplay, toPublicSpy, toPublicOpt, SRC };
