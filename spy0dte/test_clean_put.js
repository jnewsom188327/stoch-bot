// Clean put: the exit rules, then the live code path run minute by minute on every saved day (no network, no orders).
// Fake quotes: ask = the contract's next bar open + 1c at entry; bids walk each later bar low -> high -> close.
const fs = require("fs"), path = require("path"), os = require("os"), assert = require("assert");
const { CleanPut, step, strikeFor } = require("./clean_put/run");

const pos = () => ({ fill: 1, min: 10, best: -1e9, heat: 0, last: null, done: false });
let p = pos(); step(p, 1.21, 11); assert.strictEqual(p.why, "target");
p = pos(); step(p, 0.79, 11); assert.strictEqual(p.why, "stop");
p = pos(); step(p, 1.02, 15); assert.strictEqual(p.why, "cut");
p = pos(); step(p, 1.06, 15); assert.ok(!p.done); step(p, 1.0, 70); assert.strictEqual(p.why, "time");
assert.strictEqual(strikeFor(731.3), 733);

const files = [...fs.readdirSync(path.join(__dirname, "../results")).filter((f) => /^bars_2026-1[12]-\d\d\.json$/.test(f)).map((f) => path.join(__dirname, "../results", f)),
  ...fs.readdirSync(path.join(__dirname, "vibe/bars")).map((f) => path.join(__dirname, "vibe/bars", f))];
const byDay = {}; for (const f of files) { const d = JSON.parse(fs.readFileSync(f)); byDay[d.day] = d; }

(async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "cleanput-")), missing = [];
  for (const day of Object.keys(byDay).sort()) {
    const d = byDay[day], spy = d.spy.map((r) => ({ timestamp: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] }));
    const off = spy[0].timestamp.slice(19);
    const stamp = (m) => `${day}T${String(Math.floor((m + 570) / 60)).padStart(2, "0")}:${String((m + 570) % 60).padStart(2, "0")}:00${off}`;
    const opt = {}; for (const [s, rows] of Object.entries(d.opt)) opt[s] = rows.map((r) => ({ m: r[0], timestamp: stamp(r[0]), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] == null ? 1 : r[5] }));
    let now = 0, bid = {};
    const api = {
      bars: async (sym) => (sym === "SPY" ? spy : opt[sym] || (missing.push(sym), [])).filter((b) => Date.parse(b.timestamp) < Date.parse(stamp(Math.floor(now)))),
      quotes: async ([sym]) => { const b = (opt[sym] || []).find((x) => x.m === Math.floor(now)); return { [sym]: { ask: b ? +b.open + 0.01 : 0, bid: bid[sym] || 0 } }; },
    };
    const bot = new CleanPut({ api, day, clock: () => now, out, log: () => {} });
    for (let m = 0; m < 390; m++) {
      now = m + 0.05;
      if (m > 5 && m <= 152) await bot.minute(Math.floor(Date.parse(stamp(m)) / 1000) + 3);
      if (bot.pos) {
        const b = (opt[bot.pos.sym] || []).find((x) => x.m === m);
        if (b) for (const [k, v] of [["low", 0.3], ["high", 0.6], ["close", 0.9]]) { if (!bot.pos) break; now = m + v; bid[bot.pos.sym] = +b[k]; await bot.poll(); }
      }
    }
    bot.stop();
  }
  const rows = fs.readFileSync(path.join(out, "trades.csv"), "utf8").trim().split("\n").slice(1).map((l) => l.split(","));
  const w = rows.filter((r) => +r[12] > 0).length, usd = rows.reduce((a, r) => a + +r[12], 0), perDay = {};
  for (const r of rows) perDay[r[0]] = (perDay[r[0]] || 0) + 1;
  console.log(`days ${Object.keys(byDay).length}: ${rows.length} trades, ${w} won (${Math.round((100 * w) / rows.length)}%), $${usd.toFixed(0)}; missing contracts ${new Set(missing).size}`);
  assert.ok(rows.length > 0 && Object.values(perDay).every((n) => n <= 3));
  console.log("PASS");
})().catch((e) => { console.error(e); process.exit(1); });
