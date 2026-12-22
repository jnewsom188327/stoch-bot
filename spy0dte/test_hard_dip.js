// Hard dip: the exit rules, then the live code path run minute by minute on every saved day (no network, no orders).
// Fake quotes: ask = the contract's next bar open + 1c at entry; bids walk each later bar low -> high -> close.
const fs = require("fs"), path = require("path"), os = require("os"), assert = require("assert");
const { HardDip, step } = require("./hard_dip/run");

const pos = () => ({ fill: 1, min: 10, best: 0, heat: 0, last: null, a: null, b: null });
let p = pos(); step(p, 1.21, 11); assert.strictEqual(p.a.why, "target"); assert.strictEqual(p.b, null); step(p, 1.31, 12); assert.strictEqual(p.b.why, "target");
p = pos(); step(p, 0.79, 11); assert.strictEqual(p.a.why, "stop"); assert.strictEqual(p.b.why, "stop");
p = pos(); step(p, 1.0, 40); assert.strictEqual(p.a.why, "time"); assert.strictEqual(p.b, null); step(p, 1.0, 55); assert.strictEqual(p.b.why, "time");

const files = [...fs.readdirSync(path.join(__dirname, "../results")).filter((f) => /^bars_2026-1[12]-\d\d\.json$/.test(f)).map((f) => path.join(__dirname, "../results", f)),
  ...fs.readdirSync(path.join(__dirname, "vibe/bars")).map((f) => path.join(__dirname, "vibe/bars", f))];
const byDay = {}; for (const f of files) { const d = JSON.parse(fs.readFileSync(f)); byDay[d.day] = d; }

(async () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), "harddip-")), missing = [];
  for (const day of Object.keys(byDay).sort()) {
    const d = byDay[day], spy = d.spy.map((r) => ({ timestamp: r[0], open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] }));
    const off = spy[0].timestamp.slice(19);
    const stamp = (m) => `${day}T${String(Math.floor((m + 570) / 60)).padStart(2, "0")}:${String((m + 570) % 60).padStart(2, "0")}:00${off}`;
    const opt = {}; for (const [s, rows] of Object.entries(d.opt)) opt[s] = rows.map((r) => ({ m: r[0], timestamp: stamp(r[0]), open: r[1], high: r[2], low: r[3], close: r[4], volume: r[5] == null ? 1 : r[5] }));
    let now = 0; const bid = {};
    const api = {
      bars: async (sym) => (sym === "SPY" ? spy : opt[sym] || (missing.push(sym), [])).filter((b) => Date.parse(b.timestamp) < Date.parse(stamp(Math.floor(now)))),
      quotes: async (syms) => Object.fromEntries(syms.map((s) => { const b = (opt[s] || []).find((x) => x.m === Math.floor(now)); return [s, { ask: b ? +b.open + 0.01 : 0, bid: bid[s] || 0 }]; })),
    };
    const bot = new HardDip({ api, day, clock: () => now, out, log: () => {} });
    for (let m = 0; m < 390; m++) {
      now = m + 0.05;
      if (m > 5) await bot.minute(Math.floor(Date.parse(stamp(m)) / 1000) + 3);
      for (const [k, v] of [["low", 0.3], ["high", 0.6], ["close", 0.9]]) {
        if (!bot.open.length) break;
        now = m + v;
        for (const q of bot.open) { const b = (opt[q.sym] || []).find((x) => x.m === m); bid[q.sym] = b ? +b[k] : 0; }
        await bot.poll();
      }
    }
    bot.stop();
  }
  const [head, ...rows] = fs.readFileSync(path.join(out, "trades.csv"), "utf8").trim().split("\n").map((l) => l.split(","));
  const col = (n) => rows.map((r) => +r[head.indexOf(n)]), sum = (a) => a.reduce((x, y) => x + y, 0);
  const w = col("pnl").filter((x) => x > 0).length;
  console.log(`days ${Object.keys(byDay).length}: ${rows.length} trades, ${w} won (${Math.round((100 * w) / rows.length)}%), avg ${(sum(col("pct")) / rows.length).toFixed(1)}% (±20), ${(sum(col("pct_30_20")) / rows.length).toFixed(1)}% (+30/-20), $${sum(col("pnl")).toFixed(0)}; missing contracts ${new Set(missing).size}`);
  assert.ok(rows.length > 0);
  console.log("PASS");
})().catch((e) => { console.error(e); process.exit(1); });
