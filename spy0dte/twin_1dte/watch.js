// 1DTE PAPER TWIN of the SPY Robinhood vibe trader (Dec 17). Paper only: never places an order, never touches the bot.
// Runs next to the bot in the same job and reads the bot's log. On each fill ("ratchet_on") it follows two paper positions on
// live Public quotes with the SAME exit code: the 0DTE contract the bot bought (at its fill) and the same strike expiring the
// next trading day (bought at the ask). Sells happen at the bid; a resting target fills at the target once the bid reaches it.
// Exits come from vibe/rulebook.json. Also a "degen" paper account for each: full port from $500, counting doublings (flips).
// Usage: node spy0dte/twin_1dte/watch.js      (env: PUBLIC_API_SECRET, PUBLIC_ACCOUNT_ID; stop with SIGTERM)
const fs = require("fs"), path = require("path");

const DIR = __dirname, VIBE = path.join(DIR, "..", "vibe");
const HARD_CLOSE = 355, FULL_START = 500, CONTRACTS = 2, POLL_MS = 3000;
const COLS = ["day", "fill_time", "setup", "sym_0dte", "sym_1dte", "live_pct", "fill_0dte", "pct_0dte", "why_0dte", "mins_0dte", "heat_0dte", "best_0dte", "usd_0dte",
  "fill_1dte", "pct_1dte", "why_1dte", "mins_1dte", "heat_1dte", "best_1dte", "usd_1dte", "note"];

// one paper position. CONTRACTS = 2: half sells at the target, the other half rides the floor + trail.
function open(fill, X, fillMin) { return { fill, X, fillMin, stop: -X.stop_pct, best: 0, worst: 0, half: null, last: null, out: null }; }
function step(p, bid, min) { // min = minutes after 9:30, with fraction
  if (p.out || !(bid > 0)) return p;
  const R = p.X.ratchet, g = (bid / p.fill - 1) * 100, mins = min - p.fillMin;
  p.last = { g, min };
  p.worst = Math.min(p.worst, g); p.best = Math.max(p.best, g);
  if (p.half == null && g >= R.take_all_pct - 1e-9) p.half = R.take_all_pct;
  if (p.best >= R.be_pct) p.stop = Math.max(p.stop, 0);
  if (p.best >= R.arm_pct - 1e-9) p.stop = Math.max(p.stop, R.step_pct * Math.floor((p.best + 1e-9) / R.step_pct) - R.step_pct);
  const why = g <= p.stop ? (p.stop < 0 ? "stop" : p.stop === 0 ? "floor" : "trail") : min >= HARD_CLOSE ? "3:25 close"
    : mins >= p.X.hold_min ? `${p.X.hold_min} min` : p.best < R.be_pct && mins >= R.cut_min ? `${R.cut_min} min cut` : null;
  if (why) close(p, why);
  return p;
}
function close(p, why) {
  if (p.out || !p.last) return p;
  const g = p.last.g, R = p.X.ratchet;
  p.out = { fill: p.fill, pct: p.half == null ? g : (p.half + g) / 2, why: p.half == null ? why : `half +${R.take_all_pct}% then ${why}`,
    mins: Math.floor(p.last.min - p.fillMin), heat: p.worst, best: p.best };
  return p;
}

const f = (x, d = 1) => (x == null ? "" : (+x).toFixed(d));

function fullPort(rows, k) { // k = "0dte" | "1dte": compound every trade's %, skipping trades that open while one is still on
  let bal = FULL_START, peak = FULL_START, busy = -1, day = "", n = 0;
  for (const r of rows) {
    if (r[`pct_${k}`] === "" || r[`pct_${k}`] == null) continue;
    const [h, m] = r.fill_time.split(":").map(Number), t = h * 60 + m - 570;
    if (r.day !== day) { day = r.day; busy = -1; }
    if (t < busy) continue;
    busy = t + +r[`mins_${k}`] + 1; n++;
    bal *= 1 + +r[`pct_${k}`] / 100; peak = Math.max(peak, bal);
  }
  return { bal, peak, n, flips: Math.floor(Math.log2(peak / FULL_START)) };
}

function summary(rows, day) {
  const L = [`## 1DTE paper twin · ${day}`, ""];
  for (const k of ["0dte", "1dte"]) {
    const has = rows.filter((r) => r[`pct_${k}`] !== "" && r[`pct_${k}`] != null);
    const T = has.filter((r) => r.day === day), sum = (a) => a.reduce((x, r) => x + +r[`usd_${k}`], 0), F = fullPort(rows, k);
    const share = (a, fn) => (a.length ? `${Math.round((100 * a.filter(fn).length) / a.length)}%` : "-");
    L.push(`**${k.toUpperCase()}** · today ${T.length} trades, $${f(sum(T), 0)} · all days ${has.length} trades, $${f(sum(has), 0)} (2 contracts)`,
      `- wins ${share(has, (r) => +r[`pct_${k}`] > 0)} · reached +10% ${share(has, (r) => +r[`best_${k}`] >= 10)} · avg worst heat ${has.length ? f(has.reduce((x, r) => x + +r[`heat_${k}`], 0) / has.length) : "-"}%`,
      `- degen full port from $${FULL_START}: $${f(F.bal, 0)} after ${F.n} trades · peak $${f(F.peak, 0)} · flips ${F.flips}`, "");
  }
  L.push("| time | setup | live | 0DTE | heat | 1DTE | heat |", "|---|---|---|---|---|---|---|");
  for (const r of rows.filter((x) => x.day === day)) L.push(`| ${r.fill_time} | ${r.setup} | ${r.live_pct}% | ${r.pct_0dte}% | ${r.heat_0dte}% | ${r.pct_1dte}% | ${r.heat_1dte}% |`);
  return L.join("\n") + "\n";
}

function readCsv(file) {
  if (!fs.existsSync(file)) return [];
  const [head, ...rest] = fs.readFileSync(file, "utf8").trim().split("\n"), k = head.split(",");
  return rest.map((l) => Object.fromEntries(l.split(",").map((v, i) => [k[i], v])));
}

function save(row, out) {
  fs.mkdirSync(path.join(out, "summaries"), { recursive: true });
  const file = path.join(out, "trades.csv"), key = (r) => r.day + " " + r.fill_time.padStart(8, "0") + " " + r.sym_0dte;
  const all = readCsv(file).filter((r) => key(r) !== key(row)).concat(row).sort((a, b) => key(a).localeCompare(key(b)));
  fs.writeFileSync(file, [COLS.join(","), ...all.map((r) => COLS.map((c) => r[c] ?? "").join(","))].join("\n") + "\n");
  fs.writeFileSync(path.join(out, "summaries", `${row.day}.md`), summary(all, row.day));
}

class Watcher {
  // api: { quotes([syms], "OPTION"), expirations("SPY") }; now() -> { day, hms, min (minutes after 9:30) }
  constructor({ api, now, out = DIR, vibe = VIBE }) { Object.assign(this, { api, now, out, vibe, seen: 0, live: [], exp: null }); }
  events() { // new, complete lines of today's bot log
    const file = path.join(this.vibe, "logs", `${this.now().day}.jsonl`);
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, "utf8").split("\n").slice(0, -1), fresh = lines.slice(this.seen);
    this.seen = lines.length;
    return fresh.map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  }
  skip() { this.events(); } // at start: ignore what an earlier run logged
  async tick() {
    const t = this.now();
    for (const e of this.events()) {
      if (e.event === "ratchet_on") this.live.push({ sym: e.sym, fill: e.fill, at: e.at, min: t.min, setup: null, livePct: null, p: null, saved: false });
      if (e.event === "trade") { const x = this.live.find((y) => y.sym === e.sym && !y.setup); if (x) { x.setup = e.setup; x.livePct = e.ret; } }
      // the setup name is logged at the order, before the fill
      if (e.event === "order_buy" || e.event === "order_buy_rest") (this.setups = this.setups || {})[e.sym] = e.setup;
    }
    const need = this.live.filter((x) => !x.saved);
    if (!need.length) return;
    if (!this.exp) this.exp = (await this.api.expirations("SPY")).find((d) => d > t.day);
    const tag = this.exp.slice(2, 4) + this.exp.slice(5, 7) + this.exp.slice(8, 10), one = (s) => s.slice(0, 3) + tag + s.slice(9);
    const Q = await this.api.quotes([...new Set(need.flatMap((x) => [x.sym, one(x.sym)]))], "OPTION");
    const rb = JSON.parse(fs.readFileSync(path.join(this.vibe, "rulebook.json"), "utf8"));
    for (const x of need) {
      const q0 = Q[x.sym], q1 = Q[one(x.sym)];
      x.name = x.name || (this.setups || {})[x.sym] || x.setup;
      if (!x.p) {
        const X = (rb.setups.find((s) => s.id === x.name) || rb.setups[0]).exit; // Dec 17: every setup has the same exit
        if (!X || !X.ratchet || !(+q1?.ask > 0)) continue;
        x.p = { "0dte": open(x.fill, X, x.min), "1dte": open(+q1.ask, X, x.min) };
      }
      step(x.p["0dte"], +q0?.bid, t.min); step(x.p["1dte"], +q1?.bid, t.min);
      if (x.p["0dte"].out && x.p["1dte"].out && x.livePct != null) this.record(x, one(x.sym), t.day);
    }
  }
  record(x, sym1, day) {
    const row = { day, fill_time: x.at, setup: x.setup || x.name, sym_0dte: x.sym, sym_1dte: sym1, live_pct: x.livePct ?? "", note: "" };
    for (const k of ["0dte", "1dte"]) {
      const s = x.p[k].out;
      if (!s) { row.note += `no ${k} result; `; continue; }
      Object.assign(row, { [`fill_${k}`]: f(s.fill, 2), [`pct_${k}`]: f(s.pct), [`why_${k}`]: s.why, [`mins_${k}`]: s.mins,
        [`heat_${k}`]: f(s.heat), [`best_${k}`]: f(s.best), [`usd_${k}`]: f(s.fill * s.pct * CONTRACTS, 0) });
    }
    x.saved = true;
    save(row, this.out);
  }
  finish() { // the bot's run ended: close whatever is still open at the last bid seen and record it
    for (const x of this.live.filter((y) => !y.saved && y.p)) {
      close(x.p["0dte"], "bot ended"); close(x.p["1dte"], "bot ended");
      this.record(x, x.sym.slice(0, 3) + this.exp.slice(2).replace(/-/g, "") + x.sym.slice(9), this.now().day);
    }
  }
}

module.exports = { Watcher, open, step, close };

if (require.main === module) {
  const { PublicAPI, sleep } = require("../public");
  const now = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(new Date()).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, hms: `${p.hour}:${p.minute}:${p.second}`, min: +p.hour * 60 + +p.minute + +p.second / 60 - 570 };
  };
  let stop = false;
  process.on("SIGTERM", () => { stop = true; });
  (async () => {
    const w = new Watcher({ api: new PublicAPI(process.env.PUBLIC_API_SECRET, { accountId: process.env.PUBLIC_ACCOUNT_ID || "" }), now });
    w.skip();
    while (!stop) {
      try { await w.tick(); } catch (e) { console.log("twin:", String(e.message || e).slice(0, 200)); }
      await sleep(POLL_MS);
    }
    try { await w.tick(); } catch {}
    w.finish();
  })().catch((e) => { console.error(e); process.exit(1); });
}
