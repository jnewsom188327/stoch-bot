// CLEAN PUT, PAPER ONLY (Dec 22). Never places an order and shares no code path with the trading bot's run.
// Reads marks the same way the bot does (vibe/live.js on Public bars) and takes ONE signal:
//   put arrow on the fear/greed pane, 9:35-12:00, no Clean VF running against the put (cvf_ok), background shade still against it.
// Buys 1 put, 1 strike IN the money, at the ask, right after the signal's minute closes (a late one is skipped, not chased).
// Exits on live bids: +20% / -20%; out at 5 min if it never reached +5%; 60 min max; 3:25 close.
// One trade at a time, up to 3 a day, done after the first winner. $2,000 paper balance, 1 contract.
// The rule was picked on the Nov 3 - Dec 21 saved bars, so its replay numbers are in-sample; this run is the fresh test.
// Usage: node spy0dte/clean_put/run.js   (env: PUBLIC_API_SECRET, PUBLIC_ACCOUNT_ID)
const fs = require("fs"), path = require("path");
const { VibeCore, loadRulebook } = require("../vibe/core");
const { LiveDay } = require("../vibe/live");
const { coreT, osi, closedOnly } = require("../marks");

const START = 2000, TARGET = 20, STOP = 20, CUT_MIN = 5, CUT_GAIN = 5, HOLD_MIN = 60, TRIES = 3, FROM = 5, TO = 150;
const LATE_MIN = 0.75; // minutes after the signal bar closed; one minute late took the replay from 78% to 60% won
const HARD_CLOSE = 355;
const COLS = ["day", "time", "signal_min", "delay_s", "sym", "fill", "exit", "pct", "best", "heat", "mins", "why", "pnl", "balance"];

const wanted = (vm) => vm.k === "P" && vm.s === "P" && vm.tod >= FROM && vm.tod < TO && !!(vm.readings && vm.readings.cvf_ok && !vm.readings.shade_ok);
const strikeFor = (spyClose) => Math.ceil(spyClose) + 1; // put, 1 in the money

// one paper contract stepped on the bid; min = minutes after 9:30 with fraction
function step(p, bid, min) {
  if (p.done || !(bid > 0)) return;
  const g = (bid / p.fill - 1) * 100;
  p.best = Math.max(p.best, g); p.heat = Math.min(p.heat, g); p.last = { bid, min };
  const why = g <= -STOP ? "stop" : g >= TARGET ? "target" : min - p.min >= CUT_MIN && p.best < CUT_GAIN ? "cut" : min - p.min >= HOLD_MIN ? "time" : min >= HARD_CLOSE ? "close" : null;
  if (why) finish(p, why);
}
function finish(p, why) {
  if (p.done || !p.last) return;
  Object.assign(p, { done: true, why, exit: p.last.bid, pnl: 100 * (p.last.bid - p.fill), pct: (p.last.bid / p.fill - 1) * 100, mins: Math.floor(p.last.min - p.min) });
}

function readCsv(file) {
  if (!fs.existsSync(file)) return [];
  const [head, ...rest] = fs.readFileSync(file, "utf8").trim().split("\n"), k = head.split(",");
  return rest.map((l) => Object.fromEntries(l.split(",").map((v, i) => [k[i], v])));
}

class CleanPut {
  // api: { bars(sym, type), quotes([syms], "OPTION") }; clock() = minutes after 9:30 now
  constructor({ api, day, clock, out = __dirname, log = console.log }) {
    Object.assign(this, { api, day, clock, out, log, pos: null, opt: {}, lastB: -1, signals: [], spy: [] });
    this.file = path.join(out, "trades.csv");
    this.rows = readCsv(this.file);
    this.core = new VibeCore({ rb: loadRulebook(), state: { balance: 1000 }, mode: "sim", disabled: {}, maxContracts: 1, maxOpen: 1, log: () => {} });
    this.core.newDay(day);
    this.ld = new LiveDay({ day, core: this.core, historyBeforeFirstBar: true, root: "SPY", onMark: (vm) => { if (vm.tod >= this.ld.tradeFrom && wanted(vm)) this.signals.push(vm); } });
    this.ld.needCvf = true;
  }
  balance() { return this.rows.length ? +this.rows[this.rows.length - 1].balance : START; }
  today() { return this.rows.filter((x) => x.day === this.day); }
  doneForDay() { const t = this.today(); return t.length >= TRIES || t.some((x) => +x.pnl > 0); }

  async bars(sym) { return (await this.api.bars(sym, "OPTION")).filter((b) => String(b.timestamp).slice(0, 10) === this.day); }

  // feed a newly closed SPY bar to the mark reader, then enter a new signal
  async minute(nowSec) {
    const spy = closedOnly((await this.api.bars("SPY", "EQUITY")).filter((b) => String(b.timestamp).slice(0, 10) === this.day), nowSec);
    if (!spy.length) return;
    const t = coreT(spy[spy.length - 1]), B = (((t % 86400) + 86400) % 86400) / 60 - 570;
    if (B <= this.lastB || B > TO) return;
    const close = +spy[spy.length - 1].close;
    const panes = [osi(this.day, "C", Math.floor(close) + 1), osi(this.day, "P", Math.ceil(close) - 1)];
    for (const s of new Set([...panes, ...this.ld.needSyms()])) this.opt[s] = closedOnly(await this.bars(s), nowSec);
    this.lastB = B; this.spy = spy;
    this.ld.onBar(B, spy, Object.fromEntries(panes.map((s) => [s, this.opt[s]])), (s) => this.opt[s] || null);
    for (const vm of this.signals.splice(0)) await this.enter(vm);
  }

  async enter(vm) {
    const late = this.clock() - (vm.tod + 1);
    if (this.pos || this.doneForDay()) return;
    if (late > LATE_MIN) return this.log(`skip ${vm.t}: ${Math.round(late * 60)}s late`);
    const bar = this.spy.find((b) => (((coreT(b) % 86400) + 86400) % 86400) / 60 - 570 === vm.tod);
    if (!bar) return;
    const sym = osi(this.day, "P", strikeFor(+bar.close));
    const Q = await this.api.quotes([sym], "OPTION"), ask = +(Q[sym] && Q[sym].ask) || 0, min = this.clock();
    if (!(ask > 0)) return this.log(`skip ${vm.t}: no ask for ${sym}`);
    this.pos = { sym, fill: ask, min, signal: vm.t, delay: Math.round((min - (vm.tod + 1)) * 60), best: -1e9, heat: 0, last: null, done: false,
      time: `${Math.floor((min + 570) / 60)}:${String(Math.floor((min + 570) % 60)).padStart(2, "0")}` };
    this.log("paper buy", sym, "@", ask, "signal", vm.t, `${this.pos.delay}s after the bar`);
  }

  async poll() {
    const p = this.pos; if (!p) return;
    const Q = await this.api.quotes([p.sym], "OPTION");
    step(p, +(Q[p.sym] && Q[p.sym].bid), this.clock());
    if (p.done) this.record(p);
  }

  record(p) {
    const f = (x) => (+x).toFixed(2), balance = this.balance() + p.pnl;
    this.rows.push({ day: this.day, time: p.time, signal_min: p.signal, delay_s: p.delay, sym: p.sym, fill: f(p.fill), exit: f(p.exit),
      pct: f(p.pct), best: f(p.best), heat: f(p.heat), mins: p.mins, why: p.why, pnl: f(p.pnl), balance: f(balance) });
    this.pos = null; this.log("paper sell", p.sym, "@", p.exit, p.why, f(p.pct) + "%");
    this.save();
  }
  save() {
    fs.mkdirSync(path.join(this.out, "summaries"), { recursive: true });
    fs.writeFileSync(this.file, [COLS.join(","), ...this.rows.map((r) => COLS.map((c) => r[c] ?? "").join(","))].join("\n") + "\n");
    const n = this.rows.length, w = this.rows.filter((r) => +r.pnl > 0).length;
    const L = [`## Clean put (paper) · ${this.day}`, "", "| time | result | best | heat | why | $ | delay | balance |", "|---|---|---|---|---|---|---|---|"];
    for (const r of this.today()) L.push(`| ${r.time} | ${r.pct}% | ${r.best}% | ${r.heat}% | ${r.why} | ${r.pnl} | ${r.delay_s}s | ${r.balance} |`);
    L.push("", `All time: ${w} of ${n} won, $${(this.balance() - START).toFixed(2)}.`);
    fs.writeFileSync(path.join(this.out, "summaries", `${this.day}.md`), L.join("\n") + "\n");
  }
  stop() { const p = this.pos; if (p) { finish(p, "run ended"); if (p.done) this.record(p); } this.save(); }
}

module.exports = { CleanPut, step, finish, wanted, strikeFor, COLS };

if (require.main === module) {
  const { PublicAPI, sleep } = require("../public");
  const et = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday, min: +p.hour * 60 + +p.minute + +p.second / 60 - 570 };
  };
  (async () => {
    let t = et();
    if (["Sat", "Sun"].includes(t.weekday) || t.min < -45 || t.min > TO) { console.log("Outside the morning window."); return; }
    const api = new PublicAPI(process.env.PUBLIC_API_SECRET, { accountId: process.env.PUBLIC_ACCOUNT_ID || "" });
    const bot = new CleanPut({ api, day: t.day, clock: () => et().min });
    let stop = false;
    process.on("SIGTERM", () => { stop = true; });
    // run until the window has passed and nothing is held
    while (!stop && ((t = et()).min <= TO + 2 || bot.pos) && t.min <= HARD_CLOSE + 1) {
      try {
        // keep asking until the last minute's bar is in, so a signal is taken seconds after it prints
        if (t.min > FROM && t.min <= TO + 2 && bot.lastB < Math.floor(t.min) - 1) await bot.minute(Math.floor(Date.now() / 1000));
        await bot.poll();
      } catch (e) { console.log("clean put:", String(e.message || e).slice(0, 200)); }
      await sleep(2000);
    }
    bot.stop();
  })().catch((e) => { console.error(e); process.exit(1); });
}
