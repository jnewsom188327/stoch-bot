// HARD DIP, PAPER ONLY (Dec 22). Never places an order and shares no code path with the trading bot's run.
// Signal: hard_dip/rule.js on Public 1-min bars. Buys 1 contract 1 strike OTM at the ask right after the signal's minute
// closes (more than 45 s late = skipped). Scored exit: +20% / -20% on the bid, 30 min max. A second exit (+30/-20, 45 min)
// is logged beside it for comparison. Every signal is its own paper trade, 15 min cool-down per side. $2,000 paper balance.
// The rule was picked on the Nov 3 - Dec 21 saved bars (in-sample, and about what chance search also finds); this is the test.
// Two jobs share the day (GitHub's 6 h limit): HANDOFF=<minute> passes open trades on; STATE=<json> picks them up.
// Usage: node spy0dte/hard_dip/run.js   (env: PUBLIC_API_SECRET, PUBLIC_ACCOUNT_ID, HANDOFF, STATE)
const fs = require("fs"), path = require("path");
const CVF = require("../cleanvf");
const { coreT, osi, closedOnly } = require("../marks");
const { setup, otherStalled, otmStrike, otherSide, FIRST, LAST, COOL } = require("./rule");

const START = 2000, LATE_MIN = 0.75, HARD_CLOSE = 385;
const EXITS = { a: { target: 20, stop: 20, hold: 30 }, b: { target: 30, stop: 20, hold: 45 } };
const COLS = ["day", "time", "signal_min", "side", "delay_s", "sym", "fill", "exit", "pct", "mins", "why", "pct_30_20", "why_30_20", "best", "heat", "pnl", "balance"];

const minOf = (b) => (((coreT(b) % 86400) + 86400) % 86400) / 60 - 570;
const rowsOf = (bars) => bars.map((b) => [minOf(b), +b.open, +b.high, +b.low, +b.close, +b.volume || 0]).filter((r) => r[0] >= 0 && r[0] < 390);

// one paper contract stepped on the bid; min = minutes after 9:30 with fraction. Each exit closes on its own.
function step(p, bid, min) {
  if (!(bid > 0)) return;
  const g = (bid / p.fill - 1) * 100;
  p.last = { bid, min };
  if (!p.a) { p.best = Math.max(p.best, g); p.heat = Math.min(p.heat, g); }
  for (const [n, x] of Object.entries(EXITS)) {
    const why = g <= -x.stop ? "stop" : g >= x.target ? "target" : min - p.min >= x.hold ? "time" : min >= HARD_CLOSE ? "close" : null;
    if (why) close(p, n, why);
  }
}
function close(p, n, why) {
  if (!p[n] && p.last) p[n] = { why, exit: p.last.bid, pct: (p.last.bid / p.fill - 1) * 100, mins: Math.floor(p.last.min - p.min) };
}

function readCsv(file) {
  if (!fs.existsSync(file)) return [];
  const [head, ...rest] = fs.readFileSync(file, "utf8").trim().split("\n"), k = head.split(",");
  return rest.map((l) => Object.fromEntries(l.split(",").map((v, i) => [k[i], v])));
}

class HardDip {
  // api: { bars(sym, type), quotes([syms], "OPTION") }; clock() = minutes after 9:30 now
  constructor({ api, day, clock, out = __dirname, log = console.log, state = null }) {
    Object.assign(this, { api, day, clock, out, log, open: (state && state.open) || [], last: (state && state.last) || {}, lastB: -1 });
    this.file = path.join(out, "trades.csv");
    this.rows = readCsv(this.file);
  }
  balance() { return this.rows.length ? +this.rows[this.rows.length - 1].balance : START; }
  state() { return { open: this.open, last: this.last }; }
  async bars(sym, type) { return (await this.api.bars(sym, type)).filter((b) => String(b.timestamp).slice(0, 10) === this.day); }

  // look at the newest closed SPY bar once
  async minute(nowSec) {
    const spy = rowsOf(closedOnly(await this.bars("SPY", "EQUITY"), nowSec));
    if (!spy.length) return;
    const i = spy[spy.length - 1][0];
    if (i <= this.lastB) return;
    this.lastB = i;
    if (i < FIRST || i > LAST) return;
    const D = CVF.dense(spy, i + 1), V = Array(i + 1).fill(0);
    for (const r of spy) V[r[0]] = r[5];
    for (const side of ["C", "P"]) {
      if (i - (this.last[side] ?? -99) < COOL) continue;
      const s = setup({ ...D, V }, i, side);
      if (!s) continue;
      const other = osi(this.day, otherSide(side), otmStrike(otherSide(side), D.C[i]));
      const od = CVF.dense(rowsOf(closedOnly(await this.bars(other, "OPTION"), nowSec)), i + 1);
      if (!od || !otherStalled(od.H, s.k, i)) continue;
      await this.enter(i, side, D.C[i]);
    }
  }

  async enter(i, side, close_) {
    const late = this.clock() - (i + 1);
    if (late > LATE_MIN) return this.log(`skip minute ${i} ${side}: ${Math.round(late * 60)}s late`);
    const sym = osi(this.day, side, otmStrike(side, close_));
    const Q = await this.api.quotes([sym], "OPTION"), ask = +(Q[sym] && Q[sym].ask) || 0, min = this.clock();
    if (!(ask >= 0.09)) return this.log(`skip minute ${i} ${side}: ask ${ask} for ${sym}`);
    this.last[side] = i;
    this.open.push({ sym, side, i, fill: ask, min, delay: Math.round((min - (i + 1)) * 60), best: 0, heat: 0, last: null, a: null, b: null,
      time: `${Math.floor((min + 570) / 60)}:${String(Math.floor((min + 570) % 60)).padStart(2, "0")}` });
    this.log("paper buy", sym, "@", ask, `signal minute ${i}`);
  }

  async poll() {
    if (!this.open.length) return;
    const Q = await this.api.quotes([...new Set(this.open.map((p) => p.sym))], "OPTION");
    for (const p of this.open) step(p, +(Q[p.sym] && Q[p.sym].bid), this.clock());
    this.settle();
  }
  settle() {
    const done = this.open.filter((p) => p.a && p.b);
    if (!done.length) return;
    this.open = this.open.filter((p) => !done.includes(p));
    const f = (x) => (+x).toFixed(2);
    for (const p of done) {
      const pnl = 100 * (p.a.exit - p.fill);
      this.rows.push({ day: this.day, time: p.time, signal_min: p.i, side: p.side, delay_s: p.delay, sym: p.sym, fill: f(p.fill), exit: f(p.a.exit),
        pct: f(p.a.pct), mins: p.a.mins, why: p.a.why, pct_30_20: f(p.b.pct), why_30_20: p.b.why, best: f(p.best), heat: f(p.heat), pnl: f(pnl), balance: f(this.balance() + pnl) });
      this.log("paper sell", p.sym, p.a.why, f(p.a.pct) + "%", "| 30/20:", p.b.why, f(p.b.pct) + "%");
    }
    this.save();
  }
  save() {
    fs.mkdirSync(path.join(this.out, "summaries"), { recursive: true });
    fs.writeFileSync(this.file, [COLS.join(","), ...this.rows.map((r) => COLS.map((c) => r[c] ?? "").join(","))].join("\n") + "\n");
    const n = this.rows.length, w = this.rows.filter((r) => +r.pnl > 0).length;
    const avg = (k) => (n ? this.rows.reduce((a, r) => a + +r[k], 0) / n : 0);
    const L = [`## Hard dip (paper) · ${this.day}`, "", "| time | side | ±20 | why | +30/-20 | $ | balance |", "|---|---|---|---|---|---|---|"];
    for (const r of this.rows.filter((x) => x.day === this.day)) L.push(`| ${r.time} | ${r.side} | ${r.pct}% | ${r.why} | ${r.pct_30_20}% | ${r.pnl} | ${r.balance} |`);
    L.push("", `All time: ${w} of ${n} won, $${(this.balance() - START).toFixed(2)}; average ${avg("pct").toFixed(1)}% (±20), ${avg("pct_30_20").toFixed(1)}% (+30/-20).`);
    fs.writeFileSync(path.join(this.out, "summaries", `${this.day}.md`), L.join("\n") + "\n");
  }
  stop() { for (const p of this.open) { close(p, "a", "run ended"); close(p, "b", "run ended"); } this.settle(); this.save(); }
}

module.exports = { HardDip, step, rowsOf, EXITS, COLS };

if (require.main === module) {
  const { PublicAPI, sleep } = require("../public");
  const et = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday, min: +p.hour * 60 + +p.minute + +p.second / 60 - 570 };
  };
  (async () => {
    let t = et();
    const handoff = +process.env.HANDOFF || 0;
    const state = process.env.STATE ? JSON.parse(process.env.STATE) : null;
    if (["Sat", "Sun"].includes(t.weekday) || t.min < -105 || t.min > HARD_CLOSE) { console.log("Outside market hours."); return; }
    const api = new PublicAPI(process.env.PUBLIC_API_SECRET, { accountId: process.env.PUBLIC_ACCOUNT_ID || "" });
    const bot = new HardDip({ api, day: t.day, clock: () => et().min, state });
    let stop = false;
    process.on("SIGTERM", () => { stop = true; });
    while (!stop && ((t = et()).min <= LAST + 2 || bot.open.length) && t.min <= HARD_CLOSE + 1 && !(handoff && t.min >= handoff)) {
      try {
        if (t.min > FIRST && t.min <= LAST + 2 && bot.lastB < Math.floor(t.min) - 1) await bot.minute(Math.floor(Date.now() / 1000));
        await bot.poll();
      } catch (e) { console.log("hard dip:", String(e.message || e).slice(0, 200)); }
      await sleep(2000);
    }
    if (handoff && !stop && t.min >= handoff) {
      bot.save();
      if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `state=${JSON.stringify(bot.state())}\n`);
      return;
    }
    bot.stop();
  })().catch((e) => { console.error(e); process.exit(1); });
}
