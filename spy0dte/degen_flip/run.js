// DEGEN FLIP, PAPER ONLY (Dec 17). Never places an order and shares no code path with the live bot's run.
// Reads marks the same way the bot does (vibe/live.js on Public bars) and takes only two setups:
//   put  = white dot put + trend your way + first dots
//   call = Swing Break call + dot before + swing run
// Full port from $250, one trade at a time, done after 2 losing trades in a day. Two contract styles, three trails each:
//   otm1  = the mark's 1-out contract (what the setup stats were measured on)
//   cheap = the first strike further out asking $0.85 or less, 3+ contracts; one is sold on a stall (no new high for 150 s)
// Exits on live bids: -25% stop; out at 5 min if never +10%; at +10% floor +5%; from +15% floor = best - trail;
// above +30% floor = the lower of best - trail and 60% of best. Fills: buy at the ask, sell at the bid.
// Usage: node spy0dte/degen_flip/run.js   (env: PUBLIC_API_SECRET, PUBLIC_ACCOUNT_ID)
const fs = require("fs"), path = require("path");
const { VibeCore, loadRulebook } = require("../vibe/core");
const { LiveDay } = require("../vibe/live");
const { coreT, osi, closedOnly } = require("../marks");

const START = 250, TRAILS = [10, 15, 20], STYLES = ["otm1", "cheap"], STOP = 25, DUD_MIN = 5, STALL_SEC = 150, CHEAP_MAX = 0.85, HARD_CLOSE = 355;
const COLS = ["day", "time", "setup", "style", "trail", "sym", "qty", "fill", "exit", "pct", "best", "heat", "mins", "why", "pnl", "balance"];

const wanted = (vm) => {
  const r = vm.readings || {};
  if (vm.k === "D" && vm.s === "P" && r.trend_your_way && r.first_dots) return "put";
  if (vm.k === "S" && vm.s === "C" && r.dot_before && r.swing_run) return "call";
  return null;
};

function floorFor(best, trail) {
  if (best < 10) return -STOP;
  if (best < 15) return 5;
  return Math.max(5, best > 30 ? Math.min(best - trail, best * 0.6) : best - trail);
}

// one paper position, stepped on the bid; min = minutes after 9:30 with fraction
function step(p, bid, min) {
  if (p.done || !(bid > 0)) return;
  const g = (bid / p.fill - 1) * 100;
  if (g > p.best) { p.best = g; p.bestAt = min; }
  p.heat = Math.min(p.heat, g); p.last = { bid, min };
  p.floor = Math.max(p.floor, floorFor(p.best, p.trail));
  if (p.style === "cheap" && !p.part && p.best >= 10 && (min - p.bestAt) * 60 >= STALL_SEC) p.part = { qty: 1, bid };
  const why = g <= p.floor ? (p.floor < 0 ? "stop" : "floor") : min - p.min >= DUD_MIN && p.best < 10 ? "dud" : min >= HARD_CLOSE ? "close" : null;
  if (why) finish(p, why);
}
function finish(p, why) {
  if (p.done || !p.last) return;
  const sold = p.part ? p.part.qty : 0;
  const pnl = 100 * ((p.part ? (p.part.bid - p.fill) * sold : 0) + (p.last.bid - p.fill) * (p.qty - sold));
  Object.assign(p, { done: true, why: p.part ? `stall sold 1; then ${why}` : why, exit: p.last.bid, pnl, pct: (pnl / (p.fill * p.qty * 100)) * 100, mins: Math.floor(p.last.min - p.min) });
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
  key(style, trail) { return `${style}-${trail}`; }
  balance(style, trail) { const r = this.rows.filter((x) => x.style === style && +x.trail === trail); return r.length ? +r[r.length - 1].balance : START; }
  lossesToday(style, trail) { return this.rows.filter((x) => x.day === this.day && x.style === style && +x.trail === trail && +x.pnl < 0).length; }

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

  async enter({ vm, setup }, min, close) {
    const cp = vm.s, base = +vm.sym.slice(-8) / 1000, dir = cp === "C" ? 1 : -1;
    const ladder = [0, 1, 2, 3, 4, 5].map((i) => vm.sym.slice(0, -8) + String(Math.round((base + dir * i) * 1000)).padStart(8, "0"));
    const Q = await this.api.quotes(ladder, "OPTION");
    const ask = (s) => +(Q[s] && Q[s].ask) || 0;
    const pick = { otm1: ladder[0], cheap: ladder.find((s) => ask(s) > 0 && ask(s) <= CHEAP_MAX) };
    for (const style of STYLES) for (const trail of TRAILS) {
      const sym = pick[style], a = sym ? ask(sym) : 0, key = this.key(style, trail);
      if (!(a > 0) || this.open[key] || this.lossesToday(style, trail) >= 2) continue;
      const qty = Math.floor(this.balance(style, trail) / (a * 100));
      if (qty < (style === "cheap" ? 3 : 1)) continue; // can't afford it
      this.open[key] = { setup, style, trail, sym, qty, fill: a, min, best: -1e9, bestAt: min, heat: 0, floor: -STOP, part: null, last: null, done: false,
        time: `${Math.floor((min + 570) / 60)}:${String(Math.floor((min + 570) % 60)).padStart(2, "0")}` };
      console.log("paper buy", key, setup, sym, qty, "@", a);
    }
  }

  async poll(min) {
    const live = Object.values(this.open);
    if (!live.length) return;
    const Q = await this.api.quotes([...new Set(live.map((p) => p.sym))], "OPTION");
    for (const p of live) { step(p, +(Q[p.sym] && Q[p.sym].bid), min); if (p.done) this.record(p); }
  }

  record(p) {
    const f = (x) => (+x).toFixed(2), balance = this.balance(p.style, p.trail) + p.pnl;
    this.rows.push({ day: this.day, time: p.time, setup: p.setup, style: p.style, trail: p.trail, sym: p.sym, qty: p.qty, fill: f(p.fill), exit: f(p.exit),
      pct: f(p.pct), best: f(p.best), heat: f(p.heat), mins: p.mins, why: p.why, pnl: f(p.pnl), balance: f(balance) });
    delete this.open[this.key(p.style, p.trail)];
    this.save();
  }
  save() {
    fs.mkdirSync(path.join(this.out, "summaries"), { recursive: true });
    fs.writeFileSync(this.file, [COLS.join(","), ...this.rows.map((r) => COLS.map((c) => r[c] ?? "").join(","))].join("\n") + "\n");
    const L = [`## Degen flip (paper) · ${this.day}`, "", "| contract | trail | trades today | today $ | balance |", "|---|---|---|---|---|"];
    for (const style of STYLES) for (const trail of TRAILS) {
      const T = this.rows.filter((r) => r.day === this.day && r.style === style && +r.trail === trail);
      L.push(`| ${style} | ${trail} | ${T.length} | ${T.reduce((a, r) => a + +r.pnl, 0).toFixed(0)} | ${this.balance(style, trail).toFixed(0)} |`);
    }
    fs.writeFileSync(path.join(this.out, "summaries", `${this.day}.md`), L.join("\n") + "\n");
  }
  stop() { for (const p of Object.values(this.open)) { finish(p, "run ended"); if (p.done) this.record(p); } this.save(); }
}

module.exports = { Flip, step, finish, floorFor, wanted };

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
