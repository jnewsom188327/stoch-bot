// DEGEN FLIP RUNNER, PAPER ONLY (Dec 17). Never places an order and shares no code path with the live bot's run.
// Reads marks the same way the bot does (vibe/live.js on Public bars) and takes only two setups:
//   put  = white dot put + trend your way + first dots
//   call = SPY pane arrow call + dot before + Vix Fix reversal
// Full port from $300, 2 contracts (1-out, or the first strike further out that fits), one trade at a time, done after 2 losses.
// Exits on live bids: stop -50%; sell 1 at +30%; the runner's stop is then 60% of its best gain (never under break-even);
// out after 150 min or at 3:25. Fills: buy at the ask, sell at the bid. A balance under $100 restarts at $300.
// Usage: node spy0dte/degen_flip/run.js   (env: PUBLIC_API_SECRET, PUBLIC_ACCOUNT_ID)
const fs = require("fs"), path = require("path");
const { VibeCore, loadRulebook } = require("../vibe/core");
const { LiveDay } = require("../vibe/live");
const { coreT, osi, closedOnly } = require("../marks");

const START = 300, RESTART_UNDER = 100, STOP = 50, FIRST = 30, KEEP = 0.6, HOLD_MIN = 150, HARD_CLOSE = 355;
const COLS = ["day", "time", "setup", "sym", "qty", "fill", "exit", "pct", "best", "heat", "mins", "why", "pnl", "balance"];

const wanted = (vm) => {
  const r = vm.readings || {};
  if (vm.k === "D" && vm.s === "P" && r.trend_your_way && r.first_dots) return "put";
  if (vm.k === "P" && vm.src === "SPY" && vm.s === "C" && r.dot_before && r.vixfix_reversal) return "call";
  return null;
};

// one paper position of 2 contracts, stepped on the bid; min = minutes after 9:30 with fraction
function step(p, bid, min) {
  if (p.done || !(bid > 0)) return;
  const g = (bid / p.fill - 1) * 100;
  p.best = Math.max(p.best, g); p.heat = Math.min(p.heat, g); p.last = { bid, min };
  if (!p.part && g >= FIRST) p.part = { bid };
  const stop = p.part ? Math.max(0, p.best * KEEP) : -STOP;
  const why = g <= stop ? (p.part ? "runner stop" : "stop") : min - p.min >= HOLD_MIN ? "time" : min >= HARD_CLOSE ? "close" : null;
  if (why) finish(p, why);
}
function finish(p, why) {
  if (p.done || !p.last) return;
  const pnl = 100 * ((p.part ? p.part.bid : p.last.bid) - p.fill + (p.last.bid - p.fill));
  Object.assign(p, { done: true, why: p.part ? `half at +${FIRST}%; then ${why}` : why, exit: p.last.bid, pnl, pct: (pnl / (p.fill * 200)) * 100, mins: Math.floor(p.last.min - p.min) });
}

function readCsv(file) {
  if (!fs.existsSync(file)) return [];
  const [head, ...rest] = fs.readFileSync(file, "utf8").trim().split("\n"), k = head.split(",");
  return rest.map((l) => Object.fromEntries(l.split(",").map((v, i) => [k[i], v])));
}

class Flip {
  // api: { bars(sym, type), quotes([syms], "OPTION") }
  constructor({ api, day, out = __dirname }) {
    Object.assign(this, { api, day, out, open: {}, opt: {}, lastB: -1 });
    this.file = path.join(out, "trades.csv");
    this.rows = readCsv(this.file);
    this.core = new VibeCore({ rb: loadRulebook(), state: { balance: 1000 }, mode: "sim", disabled: {}, maxContracts: 1, maxOpen: 1, log: () => {} });
    this.core.newDay(day);
    this.signals = [];
    this.ld = new LiveDay({ day, core: this.core, historyBeforeFirstBar: true, root: "SPY", onMark: (vm) => { const s = wanted(vm); if (s && vm.tod >= this.ld.tradeFrom) this.signals.push({ vm, setup: s }); } });
  }
  balance() { const b = this.rows.length ? +this.rows[this.rows.length - 1].balance : START; return b < RESTART_UNDER ? START : b; }
  lossesToday() { return this.rows.filter((x) => x.day === this.day && +x.pnl < 0).length; }

  async today(sym) { return (await this.api.bars(sym, "OPTION")).filter((b) => String(b.timestamp).slice(0, 10) === this.day); }

  // once a minute: feed any newly closed SPY bar to the mark reader, then enter new signals
  async minute(nowSec, min) {
    const spy = closedOnly((await this.api.bars("SPY", "EQUITY")).filter((b) => String(b.timestamp).slice(0, 10) === this.day), nowSec);
    if (!spy.length) return;
    const t = coreT(spy[spy.length - 1]), B = (((t % 86400) + 86400) % 86400) / 60 - 570;
    if (B <= this.lastB || B < 10 || B > 330) return;
    this.lastB = B;
    const close = +spy[spy.length - 1].close, C = Math.floor(close) + 1, P = Math.ceil(close) - 1;
    const panes = [osi(this.day, "C", C), osi(this.day, "P", P)];
    const k = this.ld.swing && B >= 140 ? this.ld.swing.steps : null;
    const swings = k == null ? [] : [osi(this.day, "C", C - k), osi(this.day, "P", P + k)];
    for (const s of new Set([...panes, ...swings, ...this.ld.needSyms()])) this.opt[s] = closedOnly(await this.today(s), nowSec);
    this.ld.onBar(B, spy, Object.fromEntries(panes.map((s) => [s, this.opt[s]])), (s) => this.opt[s] || null);
    for (const sig of this.signals.splice(0)) if (min - B <= 2) await this.enter(sig, min, close); // late reads are skipped
  }

  async enter({ vm, setup }, min) {
    if (this.open.p || this.lossesToday() >= 2) return;
    const base = +vm.sym.slice(-8) / 1000, dir = vm.s === "C" ? 1 : -1;
    const ladder = [0, 1, 2, 3, 4, 5].map((i) => vm.sym.slice(0, -8) + String(Math.round((base + dir * i) * 1000)).padStart(8, "0"));
    const Q = await this.api.quotes(ladder, "OPTION"), ask = (s) => +(Q[s] && Q[s].ask) || 0;
    const sym = ladder.find((s) => ask(s) > 0 && ask(s) * 200 <= this.balance());
    if (!sym) return console.log("can't afford 2 contracts", setup);
    this.open.p = { setup, sym, qty: 2, fill: ask(sym), min, best: -1e9, heat: 0, part: null, last: null, done: false,
      time: `${Math.floor((min + 570) / 60)}:${String(Math.floor((min + 570) % 60)).padStart(2, "0")}` };
    console.log("paper buy", setup, sym, "x2 @", ask(sym));
  }

  async poll(min) {
    const live = Object.values(this.open);
    if (!live.length) return;
    const Q = await this.api.quotes([...new Set(live.map((p) => p.sym))], "OPTION");
    for (const p of live) { step(p, +(Q[p.sym] && Q[p.sym].bid), min); if (p.done) this.record(p); }
  }

  record(p) {
    const f = (x) => (+x).toFixed(2), balance = this.balance() + p.pnl;
    this.rows.push({ day: this.day, time: p.time, setup: p.setup, sym: p.sym, qty: p.qty, fill: f(p.fill), exit: f(p.exit),
      pct: f(p.pct), best: f(p.best), heat: f(p.heat), mins: p.mins, why: p.why, pnl: f(p.pnl), balance: f(balance) });
    delete this.open.p;
    this.save();
  }
  save() {
    fs.mkdirSync(path.join(this.out, "summaries"), { recursive: true });
    fs.writeFileSync(this.file, [COLS.join(","), ...this.rows.map((r) => COLS.map((c) => r[c] ?? "").join(","))].join("\n") + "\n");
    const L = [`## Degen flip (paper) · ${this.day}`, "", "| time | setup | result | best | heat | $ | balance |", "|---|---|---|---|---|---|---|"];
    for (const r of this.rows.filter((x) => x.day === this.day)) L.push(`| ${r.time} | ${r.setup} | ${r.pct}% | ${r.best}% | ${r.heat}% | ${r.pnl} | ${r.balance} |`);
    fs.writeFileSync(path.join(this.out, "summaries", `${this.day}.md`), L.join("\n") + "\n");
  }
  stop() { for (const p of Object.values(this.open)) { finish(p, "run ended"); if (p.done) this.record(p); } this.save(); }
}

module.exports = { Flip, step, finish, wanted };

if (require.main === module) {
  const { PublicAPI, sleep } = require("../public");
  const et = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, sec: +p.second, min: +p.hour * 60 + +p.minute + +p.second / 60 - 570 };
  };
  (async () => {
    let t = et();
    if (t.min < -45 || t.min > HARD_CLOSE) { console.log("Outside market hours."); return; }
    const api = new PublicAPI(process.env.PUBLIC_API_SECRET, { accountId: process.env.PUBLIC_ACCOUNT_ID || "" });
    const flip = new Flip({ api, day: t.day });
    let stop = false, done = 0;
    process.on("SIGTERM", () => { stop = true; });
    while (!stop && (t = et()).min <= HARD_CLOSE + 1) {
      try {
        const m = Math.floor(t.min);
        if (m > 10 && m !== done && t.sec >= 8) { done = m; await flip.minute(Math.floor(Date.now() / 1000), et().min); }
        await flip.poll(et().min);
      } catch (e) { console.log("flip:", String(e.message || e).slice(0, 200)); }
      await sleep(3000);
    }
    flip.stop();
  })().catch((e) => { console.error(e); process.exit(1); });
}
