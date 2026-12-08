// FLOW SCALPER, live paper run inside the vibe bot (Dec 8). Never places an order: it reads the same 1-minute bars the bot already
// pulls for the 1-OTM call/put charts, runs every flow variant (flow/engine.js), and writes <bot dir>/flow/trades.csv + a summary.
// Every call from vibebot.js is fenced off so it can never stop or slow the real bot's orders (it runs after them each minute).
const fs = require("fs"), path = require("path");
const { FlowEngine, stats } = require("./engine");
const { coreT } = require("../marks");

// the variants whose trades also go to the day's log as they happen (the rest are in the CSV/summary)
const HEADLINE = ["green k2 f60 ride", "green k1.5 f40 ride", "dip k2 f60 ride veto add", "dip k1.5 f40 ride"];
const todOf = (b) => { const t = coreT(b); return (((t % 86400) + 86400) % 86400) / 60 - 570; };
const conv = (bars) => (bars || []).filter((b) => +b.volume > 0).map((b) => ({ tod: todOf(b), o: +b.open, h: +b.high, l: +b.low, c: +b.close })).sort((a, b) => a.tod - b.tod);

class FlowShadow {
  constructor({ day, dir, log, bars }) {
    this.day = day; this.dir = path.join(dir, "flow"); this.bars = bars; this.lastT = -1;
    this.eng = new FlowEngine({ log: (e, t) => { if (HEADLINE.includes(t.v)) log("flow_paper", t); } });
  }
  needSyms() { return this.eng.needSyms(); }
  active() { return this.eng.active(); }
  // B = the minute (tod) that just closed; ps = [1-OTM call, 1-OTM put] of its close, or null after 3:00 PM (manage only)
  onBar(B, ps) {
    if (B <= this.lastT) return; this.lastT = B;
    const sides = ps ? { C: { sym: ps[0], bars: conv(this.bars(ps[0])) }, P: { sym: ps[1], bars: conv(this.bars(ps[1])) } } : {};
    this.eng.onMinute(B, sides, (s) => conv(this.bars(s)));
  }
  finish(T) {
    this.eng.flatAll(T, (s) => conv(this.bars(s)));
    fs.mkdirSync(this.dir, { recursive: true });
    const f = path.join(this.dir, "trades.csv"), cols = ["day", "v", "side", "sym", "t0", "t1", "qty", "avg", "px", "ret", "pnl", "why", "drop"];
    if (!fs.existsSync(f)) fs.writeFileSync(f, cols.join(",") + "\n");
    fs.appendFileSync(f, this.eng.trades.map((t) => cols.map((c) => (c === "day" ? this.day : t[c])).join(",")).join("\n") + (this.eng.trades.length ? "\n" : ""));
    // summary: today's top 10 variants + the headline ones, and all days so far
    const all = fs.readFileSync(f, "utf8").trim().split("\n").slice(1).map((l) => { const a = l.split(","); const o = {}; cols.forEach((c, i) => (o[c] = isNaN(+a[i]) || a[i] === "" ? a[i] : +a[i])); return o; });
    const table = (T, title) => {
      const by = new Map(); for (const t of T) { if (!by.has(t.v)) by.set(t.v, []); by.get(t.v).push(t); }
      const rows = [...by.entries()].map(([v, x]) => ({ v, ...stats(x) })).sort((a, b) => b.usd - a.usd);
      const pick = [...rows.slice(0, 10), ...rows.filter((r) => HEADLINE.includes(r.v) && !rows.slice(0, 10).includes(r))];
      return [`#### ${title}`, "", "| variant | trades | won (95% range) | avg/trade | t | $ (1 contract) | worst | drawdown |", "|---|---|---|---|---|---|---|---|",
        ...pick.map((r) => `| ${r.v} | ${r.n} | ${r.wr}% (${r.lo}-${r.hi}%) | ${r.avg}% | ${r.t} | $${r.usd} | $${r.worst} | $${r.dd} |`), ""].join("\n");
    };
    const md = [`## Flow scalper (paper, no orders): ${this.day}`, "", "Buy the drop's stall, sell the bounce, ratchet-ride real pops. Fills: close + $0.01, stop - $0.01. Every variant runs on both sides.", "",
      table(this.eng.trades, "Today"), table(all, `All days (${[...new Set(all.map((t) => t.day))].length})`)].join("\n");
    fs.mkdirSync(path.join(this.dir, "summaries"), { recursive: true });
    fs.writeFileSync(path.join(this.dir, "summaries", `${this.day}.md`), md);
    return md;
  }
}

module.exports = { FlowShadow, HEADLINE };
