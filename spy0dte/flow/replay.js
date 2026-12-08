// Flow scalper on the saved bars (vibe/bars, vibe_qqq/bars): every variant, every day. Paper only.
// node spy0dte/flow/replay.js [SPY|QQQ] [top N]
const fs = require("fs"), path = require("path");
const { FlowEngine, stats } = require("./engine");

const ROOT = (process.argv[2] || "SPY").toUpperCase(), TOP = +(process.argv[3] || 15);
const dir = path.join(__dirname, "..", ROOT === "QQQ" ? "vibe_qqq" : "vibe", "bars");
const files = fs.readdirSync(dir).filter((f) => /^bars_\d{4}-\d\d-\d\d\.json$/.test(f)).sort();

function runDay(file) {
  const d = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
  const conv = (rows) => rows.filter((r) => r[5] > 0).map((r) => ({ tod: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
  const opt = {}; for (const [k, rows] of Object.entries(d.opt)) opt[k] = conv(rows);
  const yymmdd = d.day.slice(2).replace(/-/g, "");
  const osi = (cp, K) => `${ROOT}${yymmdd}${cp}${String(K * 1000).padStart(8, "0")}`;
  const eng = new FlowEngine();
  const upTo = (sym, T) => (opt[sym] || []).filter((b) => b.tod <= T);
  for (let T = 0; T < d.spy.length; T++) {
    const c = d.spy[T][4];
    const sides = { C: { sym: osi("C", Math.floor(c) + 1) }, P: { sym: osi("P", Math.ceil(c) - 1) } };
    for (const s of ["C", "P"]) sides[s].bars = upTo(sides[s].sym, T);
    eng.onMinute(T, sides, (sym) => upTo(sym, T));
  }
  eng.flatAll(389, (sym) => upTo(sym, 389));
  // context: 8%+ swings on the 1-OTM charts (zigzag, 8% reversal)
  let swings = 0;
  for (const s of ["C", "P"]) {
    const ser = []; for (let T = 0; T < d.spy.length; T++) { const c = d.spy[T][4], sym = s === "C" ? osi("C", Math.floor(c) + 1) : osi("P", Math.ceil(c) - 1); const b = (opt[sym] || []).find((x) => x.tod === T); if (b) ser.push(b.c); else if (ser.length) ser.push(NaN); }
    let lo = null, hi = null, dirn = 0;
    for (const x of ser) { if (!(x > 0)) { lo = hi = null; dirn = 0; continue; } if (lo == null) { lo = hi = x; continue; }
      if (dirn >= 0) { if (x > hi) hi = x; if (x < hi * 0.92) { if (dirn === 1) swings++; dirn = -1; lo = x; } if (dirn === 0 && x > lo * 1.08) { dirn = 1; hi = x; } }
      else { if (x < lo) lo = x; if (x > lo * 1.08) { swings++; dirn = 1; hi = x; } } }
  }
  return { day: d.day, trades: eng.trades, swings };
}

const days = files.map(runDay);
const byV = new Map();
for (const D of days) for (const t of D.trades) { if (!byV.has(t.v)) byV.set(t.v, []); t.day = D.day; byV.get(t.v).push(t); }
console.log(`${ROOT}: ${days.map((d) => `${d.day} (${d.swings} 8%+ swings)`).join(", ")}`);
const rows = [...byV.entries()].map(([v, T]) => ({ v, ...stats(T), perDay: days.map((D) => +T.filter((t) => t.day === D.day).reduce((a, t) => a + t.pnl, 0).toFixed(0)) }));
rows.sort((a, b) => b.usd - a.usd);
const show = (r) => console.log(`${r.v.padEnd(26)} ${String(r.n).padStart(4)} trades  ${String(r.wr).padStart(3)}% won (95%: ${r.lo}-${r.hi})  avg ${r.avg}%  t ${r.t}  $${r.usd}  worst $${r.worst}  dd $${r.dd}  by day ${r.perDay.join(" / ")}`);
rows.slice(0, TOP).forEach(show);
console.log("... worst:"); rows.slice(-5).forEach(show);
if (process.env.JSON) fs.writeFileSync(process.env.JSON, JSON.stringify({ root: ROOT, days: days.map((d) => ({ day: d.day, swings: d.swings })), rows }, null, 1));
module.exports = { runDay };
