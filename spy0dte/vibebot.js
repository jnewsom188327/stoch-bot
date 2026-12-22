// SPY 0DTE VIBE TRADER (Robinhood). Replaces the Fade/Trend/Swing live bot (spy0dte_fade.yml).
// Rules: spy0dte/vibe/rulebook.json (read at run time), 8 setups on the 1-out-of-the-money 0DTE contract, entries 9:45 AM - 1:00 PM.
// Decisions: spy0dte/vibe/core.js (the same code the parity test checks against the reference backtest, test_vibe_parity.js).
// Marks + readings: spy0dte/vibe/live.js (marks.js = the Edge Stress Test's own CORE; readings line for line from readings_reference).
//
//   One trade at a time (VIBE_MAX_OPEN=2: up to two, never the same contract) · 50% of the account (whole contracts, never more than Robinhood's buying power, capped by VIBE_MAX_CONTRACTS)
//   Exit: all out at +10% (resting limit sell placed right after the fill), stop -25% (bar low, then a marketable sell), 60 min max
//   Dec 15: rulebooks with a ratchet: 2+ contracts = half at +10%, the rest on the ratchet (placeTP); 1 contract = all on the ratchet
//   Day: a setup that lost once sits out the day; stop if the day gives back a third of a +25% day (Dec 16: the 2-loss day stop is off)
//   Dec 16: SWING BREAK (swing_call / swing_put) 12:00-3:00 PM on the 1-ITM contract, trail from +10%, -50% stop (rulebook exit_note_dec16)
//   dot_put_stall is OFF (see DISABLED). first_dots (1st-3rd white-dot signal on that side today, the Clean VF Calls & Puts page's
//   leans() count) is still computed live and logged.
//
// VIBE_LIVE = "yes" -> real orders on Robinhood. Anything else -> DRY RUN: the same decisions, judged on the live bars exactly like the backtest,
// with every order it would place written to the log. Prices from Public; orders to Robinhood (rh.js). Files: spy0dte/vibe/.
const fs = require("fs");
const path = require("path");
const { PublicAPI, sleep } = require("./public");
const { closedOnly, coreT, osi, shiftContract } = require("./marks");
const { VibeCore, loadRulebook } = require("./vibe/core");
const { LiveDay } = require("./vibe/live");
const X = require("./vibe/extras");
const { DegenShadow } = require("./degen/shadow");
const { FlowShadow } = require("./flow/shadow");

// QQQ on Public (Dec 3): VIBE_SYM=QQQ VIBE_BROKER=public VIBE_DIR=vibe_qqq runs the same bot on QQQ with orders to Public,
// its own rulebook (<VIBE_DIR>/rulebook.json), state, logs and summaries. Defaults = the SPY Robinhood bot, unchanged.
const SYM = (process.env.VIBE_SYM || "SPY").toUpperCase();
const BROKER = (process.env.VIBE_BROKER || "robinhood").toLowerCase();
const DIR = path.join(__dirname, process.env.VIBE_DIR || "vibe");
const STATE = path.join(DIR, "state.json");
const MODE = process.env.MODE || "run"; // run | check
const LIVE_SWITCH = process.env.VIBE_LIVE === "yes";
const MAX_C = Math.max(1, parseInt(process.env.VIBE_MAX_CONTRACTS || "1", 10) || 1);
const MAX_OPEN = Math.min(2, Math.max(1, parseInt(process.env.VIBE_MAX_OPEN || "1", 10) || 1)); // trades open at once (1 or 2)
const RATCHET_ARM_PCT = 10; // ratchet shadow (log-only): arms once the polled bid is this % over the fill
const WEAK_SETUPS = new Set(["arrow_call_stall", "q_arrow_put_fg_dot", "dot_put_strong", "call_pane_trend"]); // the strongest setups: weakness exits logged (see shadowTick)
// CAPPED CHASE (Dec 12, user: "if it works it works"): green-close / dip-then-green buys pay up to the ask when it is at most this %
// over the rule's price; further over, skip (the move is mostly done). QQQ Nov 3-Dec 11, every signal bought a minute late: 0-10% over
// won 35 of 37 (same as the rules), 10%+ over won 14 of 19 (+0.8%/trade). Set per bot (VIBE_CHASE_MAX_PCT); unset = off (rule price).
const CHASE_MAX_PCT = (() => { const v = parseFloat(process.env.VIBE_CHASE_MAX_PCT || ""); return v > 0 ? v : null; })();
const REST_MOVING_PCT = 3; // a resting-bid entry buys 1 at the ask instead when the ask is already this % over the mark's price (see workRest)
const REST_RECHECK = process.env.VIBE_REST_RECHECK === "yes"; // Dec 15 close (user approved): off. Live Dec 15 SPY Public: 2 rechecks, both -50% (-$135)
const REST_MAX_MS = 330000; // a resting bid is pulled after 5.5 min on the clock, whatever the option's bars say
const FALLING_SKIP_PCT = 10; // skip a green-close / dip-then-green buy when the ask is already this % under the rule's price (see liveEnter)
const DISABLED = process.env.VIBE_DIR === "vibe_qqq" ? require("./vibe/settings").DISABLED_QQQ : process.env.VIBE_DIR === "vibe_spy_pub" ? require("./vibe/settings").DISABLED_SPY_PUB : process.env.VIBE_DIR && process.env.VIBE_DIR !== "vibe" ? {} : require("./vibe/settings").DISABLED; // setups switched off (dot_put_stall), shared with the SPY review; another bot's rulebook lists only what it trades
const HALF_DAYS = { "2026-12-24": true, "2027-11-26": true, "2027-12-24": true };
const MARKS_UNTIL = 330;   // marks are read and logged 9:40 AM - 3:00 PM (entries only 9:45 - 1:00 by the rulebook)
const HARD_CLOSE = 355;
// RESTING TRAIL STOP (Dec 16, user: "fix it tonight" / "check this carefully"): live Dec 11-16 the trail stop lived only in the bot,
// so a fast drop between checks sold under it (Public Dec 15 lock $1.46 sold $1.10; Dec 16 lock $1.25 sold $1.14; Robinhood -5%).
// Once a trade's trail arms, a real SELL STOP order rests at the broker at the lock for the contracts riding the trail, and moves up
// as the lock steps. Every other exit cancels it first and counts what it already sold (never sells twice); the bot's own bid check
// stays as the backup. A broker that refuses option stop orders (Robinhood refuses them before 9:45) keeps the polled stop, retried
// on the next lock step. VIBE_STOP_ORDERS=no turns it off.
const STOP_ORDERS = process.env.VIBE_STOP_ORDERS !== "no";
const OPEN_POLL_MS = 1000; // Dec 16: an open trade is checked about every second (was 2-2.5 s, and longer while the minute's work ran)    // 3:25 PM: anything still open is sold (spy0dte_safety.yml closes at 3:30 as a backup)
// Dec 10 (user approved): the flow paper run (flow/engine.js holds paper trades to 3:50 PM) kept the bot running past 3:00 PM and the
// job hit GitHub's 358-min limit at 3:11 PM before the trades/marks/ratchet logs and the summary were written. It now stops keeping
// the bot alive at 2:50 PM: its open paper trades are closed at the bars when the bot finishes (flow.finish -> flatAll).
const FLOW_UNTIL = 320;    // 2:50 PM
// SPLIT EXIT (Dec 10, user approved, QQQ bot only): on the strongest setups, when 2+ contracts are bought, half (rounded up) sells at
// +10% as now; the rest (the runner) sells at the bid on the first red 1-min bar after that, or if the bid falls back to the fill.
// The 60-min clock, the 3:25 PM close and the bar stop still apply. Evidence: the log-only "first red 1-min bar" exit on QQQ's
// strongest setups, 12 live trades Dec 3-10: +29.7% total vs +15.5% real (on SPY it did worst, so SPY is unchanged).
const SPLIT_SETUPS = process.env.VIBE_DIR === "vibe_qqq" ? new Set(["q_arrow_put_fg_dot", "dot_put_strong", "call_pane_trend"]) : new Set();
// ACCOUNT SHARE (Dec 11, user: "SPY and QQQ share the money, half and half no matter how big the account"): with VIBE_ACCOUNT_SHARE=0.5
// each Public bot sizes every buy off half the account's total value (cash + open positions, read live), capped by free buying power.
const SHARE = (() => { const v = parseFloat(process.env.VIBE_ACCOUNT_SHARE || ""); return v > 0 && v < 1 ? v : null; })();
// Two bots share the Public account (SPY and QQQ): startup checks, the flatten-everything path and order cleanup only touch this
// bot's own underlying (OSI symbols start with SYM; Robinhood rows carry chain_symbol).
const ownSym = (s) => String(s || "").toUpperCase().startsWith(SYM);
const ownPos = (x) => (BROKER === "public" ? ownSym(x.option_id || (x.instrument && x.instrument.symbol)) : !x.chain_symbol || x.chain_symbol === SYM);
const ownOrd = (o) => (BROKER === "public" ? ownSym(o.instrument && o.instrument.symbol) : !o.chain_symbol || o.chain_symbol === SYM);
const r2 = (x) => Math.round(x * 100) / 100;
const usd = (x) => (x < 0 ? "-$" : "$") + Math.abs(Math.round(x)).toLocaleString("en-US");

function et(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return { day, min: +p.hour * 60 + +p.minute, sec: +p.second, hms: `${p.hour}:${p.minute}:${p.second}`, offSec: Math.round((asUTC - d.getTime()) / 1000) };
}
function loadState() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return { balance: 1000, trades: [] }; } }
function saveState(st) { fs.writeFileSync(STATE, JSON.stringify(st, null, 1)); }

async function main() {
  fs.mkdirSync(path.join(DIR, "logs"), { recursive: true });
  const T0 = et(), day = T0.day;
  const logFile = path.join(DIR, "logs", `${day}.jsonl`);
  const events = [];
  const log = (event, data = {}) => {
    const row = { at: et().hms, event, ...data };
    events.push(row);
    fs.appendFileSync(logFile, JSON.stringify(row) + "\n");
    console.log(`${row.at} ${event} ${JSON.stringify(data)}`);
  };

  const st = loadState();
  if (MODE === "run" && st.lastRunDay === day && process.env.RESTART !== "yes") { console.log(`Already ran today (${day}); exiting.`); return; }
  if (MODE === "run" && !process.env.FORCE && (T0.min < 9 * 60 || T0.min > 11 * 60)) { console.log(`Not the 9:20 ET start (it is ${T0.hms} ET); exiting.`); return; }
  const LIVE = LIVE_SWITCH;
  const rb = loadRulebook(fs.existsSync(path.join(DIR, "rulebook.json")) ? path.join(DIR, "rulebook.json") : undefined);

  const api = new PublicAPI(process.env.PUBLIC_API_SECRET, { accountId: process.env.PUBLIC_ACCOUNT_ID || "" });
  await api.auth();
  let broker = null;
  if (LIVE || MODE === "check") {
    if (BROKER === "public") { const { PublicBroker } = require("./public_broker"); broker = new PublicBroker(api); }
    else { const { RobinhoodBroker } = require("./rh"); broker = new RobinhoodBroker({ accountNumber: process.env.RH_ACCOUNT || "", log }); }
    const info = await broker.setup();
    log(BROKER, { account: "…" + String(info.account).slice(-4), type: info.type, optionLevel: info.optionLevel });
  }
  log("start", { bot: "vibe trader", rulebook: rb.version, sym: SYM, mode: LIVE ? `LIVE (${BROKER === "public" ? "Public" : "Robinhood"})` : "DRY RUN (no orders)", maxContracts: MAX_C, maxOpen: MAX_OPEN, setupsOff: DISABLED, balance: st.balance });

  if (MODE === "check") {
    const bp = await broker.optionsBuyingPower();
    const pos = (await broker.openOptionPositions()).filter(ownPos), ord = (await broker.openOptionOrders()).filter(ownOrd);
    log("check_robinhood", { buyingPower: bp, openPositions: pos.length, openOrders: ord.length });
    const spy = await api.bars(SYM, "EQUITY");
    log("check_spy_bars", { count: spy.length, last: spy.length ? spy[spy.length - 1].timestamp : null });
    if (spy.length) {
      const px = +spy[spy.length - 1].close, d0 = spy[spy.length - 1].timestamp.slice(0, 10), sym = osi(d0, "C", Math.floor(px) + 1, null, SYM);
      log("check_contract", { sym, q: (await api.quotes([sym], "OPTION"))[sym] || null, option_id: await broker.optionId(sym).catch((e) => "not found: " + String(e.message).slice(0, 80)) });
    }
    log("check_rulebook", { setups: rb.setups.map((s) => s.id), priority: rb.priority, size: rb.account.size_pct_of_account });
    return;
  }

  if (LIVE) {
    const pos = (await broker.openOptionPositions()).filter(ownPos), ord = (await broker.openOptionOrders()).filter(ownOrd);
    if (pos.length || ord.length) { log("start_refused", { openPositions: pos.length, openOrders: ord.length, note: `something is already open in the ${BROKER} account: close it first` }); writeSummary({ day, live: LIVE, st, events, rows: [], error: `something was already open in the ${BROKER} account` }); return; }
    st.balance = r2(await broker.optionsBuyingPower());
    log("buying_power", { [BROKER]: st.balance });
  }
  st.lastRunDay = day;
  const half = !!HALF_DAYS[day];

  // ---------- market data ----------
  const optCache = {};
  const quote = async (sym) => {
    const q = (await api.quotes([sym], "OPTION"))[sym];
    if (!q || q.outcome !== "SUCCESS") return null;
    const bid = +q.bid || 0, ask = +q.ask || 0, ref = bid > 0 && ask > 0 ? (bid + ask) / 2 : +q.last || 0;
    return { bid, ask, ref, spread: r2(ask - bid), spreadPct: ref > 0 ? r2(((ask - bid) / ref) * 100) : null };
  };
  const fetchOpt = async (sym, nowReal) => { optCache[sym] = closedOnly(await api.bars(sym, "OPTION"), nowReal); return optCache[sym]; };
  // Public publishes a minute's option bar a few seconds after the SPY bar (Dec 1: every call/put-chart mark, first-green entry and
  // bar stop came a full minute late). Re-fetch until each contract has the bar of minute B, for up to 20 s (a contract that didn't
  // trade that minute never gets one).
  const lastTod = (bars) => { const b = bars && bars[bars.length - 1]; if (!b) return -1; const t = coreT(b); return (((t % 86400) + 86400) % 86400) / 60 - 570; };
  // the option's close at a given minute (the rule's price for a mark at that minute)
  const closeAt = (sym, tod) => { const b = (optCache[sym] || []).find((x) => { const t = coreT(x); return (((t % 86400) + 86400) % 86400) / 60 - 570 === tod; }); return b ? +b.close : null; };
  async function fetchFresh(syms, B) {
    const t0 = Date.now(); let pending = [...new Set(syms)], tries = 0;
    for (;;) {
      await Promise.all(pending.map((s) => fetchOpt(s, Math.floor(Date.now() / 1000)))); // all at once (Dec 3: was one by one)
      await rhOverlay(pending); // Dec 15: Robinhood's real bars over Public's placeholders (Robinhood bot only)
      if (BROKER === "public" && tries === 0) pubBarAudit(pending, B);
      pending = pending.filter((s) => lastTod(optCache[s]) < B); tries++;
      if (!pending.length || Date.now() - t0 > 20000) break;
      await guard(); // Dec 15: keep watching open trades while waiting on the option bars
      await sleep(core.open.length ? OPEN_POLL_MS : 2500);
    }
    return { waitedSec: Math.round((Date.now() - t0) / 1000), tries, missing: pending };
  }
  const quoteCache = {};
  // GUARD (Dec 15): the open trades' stops / ratchet / +10% half, checked between the steps of each minute's work. That work takes
  // 4-15 s (bars, quotes, marks, extras) and nothing watched the open trades meanwhile: both Dec 14 Robinhood stops went out at :09
  // past the minute, at -30% and -26%, after the bid fell through the stop inside that gap.
  const guard = async () => { if (LIVE && core.open.some((p) => !p.pending && !p.exiting)) await checkPos(et().min - 570); };

  // ---------- the day ----------
  const rows = new Map(); // mark id -> its log row
  // BIAS GATE (Dec 18, user: "we can't buy puts on a day like today ... make the bot smarter"): spy0dte/vibe/bias.js.
  // VIBE_BIAS_GATE = on (default: refuse entries against dealer positioning + flow) | log (only log what it would refuse) | off
  const GATE = (process.env.VIBE_BIAS_GATE || "on").toLowerCase(), BIAS = require("./vibe/bias");
  const biasNow = () => { try { const sb = spyNow || []; const spot = sb.length ? +sb[sb.length - 1].close : null; return spot ? BIAS.bias({ spot, spyBars: sb, chain }) : null; } catch (e) { return null; } };
  const gate = GATE === "off" ? null : (w) => {
    const b = biasNow(); if (!b) return null;
    const side = w.m.s === "C" ? "call" : "put", why = BIAS.against(b, side);
    log("bias_gate", { setup: w.s.id, mark: w.m.t, side, verdict: why ? (GATE === "on" ? "blocked" : "would block") : "ok", ...b });
    return GATE === "on" ? why : null;
  };
  const core = new VibeCore({ rb, state: st, mode: LIVE ? "live" : "sim", exact: !LIVE, disabled: DISABLED, maxContracts: MAX_C, maxOpen: MAX_OPEN, gate, log: (e, t) => { if (e === "trade") onTrade(t); else log(e, t); } });
  const resume = process.env.RESTART === "yes" && st.day === day;
  core.newDay(day, { resume });
  if (resume) log("restart_resumed", { losses: st.losses, satOut: st.lost, dayStart: st.dayStart, locked: st.locked, note: "today's losses still count" });
  const gex = new X.Gex(log);
  // CHAIN RECORDER (Dec 18, log-only): 0DTE chain from Public each minute (volume gamma, ceiling/floor, IV, skew, greeks) -> <dir>/chain + ch_* columns
  const chain = MODE === "run" && process.env.CHAINREC !== "no" ? (() => { try { const { ChainRec } = require("./vibe/chainrec"); return new ChainRec({ api, sym: SYM, day, dir: DIR, log }); } catch (e) { log("chainrec_off", { err: String(e.message).slice(0, 120) }); return null; } })() : null;
  const mcache = {};
  let spyNow = [], paneNow = {};

  function onTrade(t) {
    const p = meta.get(t.id + "|" + t.setup) || {};
    const tr = { ...t, live: LIVE, spreadIn: p.spreadIn ?? null, spreadOut: p.spreadOut ?? null, limit: p.limit ?? t.px };
    st.trades.push(tr);
    const row = rows.get(t.id);
    if (row) Object.assign(row, { fill: tr.fill, exit: r2(tr.fill * (1 + tr.v)), result_pct: tr.ret, minutes_held: tr.mins, exit_reason: tr.why, spread_entry: tr.spreadIn });
    if (row) Object.defineProperty(row, "trade", { value: tr, enumerable: false, configurable: true });
    log(LIVE ? "trade" : "trade_DRY", tr);
    saveState(st);
  }
  const meta = new Map(); // "mark id|setup" -> { m, limit, spreadIn, spreadOut } for the trade log
  const mkey = (m, sid) => m.id + "|" + sid;
  const metaOf = (p) => { const k = mkey(p.m, p.s.id); if (!meta.has(k)) meta.set(k, { m: p.m }); return meta.get(k); };

  // DEGEN DRY RUN (Dec 3, paper only, SPY only, never orders): spy0dte/degen/shadow.js. Every call is fenced off so it can never stop the bot.
  const degen = SYM === "SPY" && process.env.DEGEN !== "no" ? new DegenShadow({ day, log, quote, bars: (s) => optCache[s] || null, hardClose: HARD_CLOSE }) : null;
  // FLOW SCALPER PAPER RUN (Dec 8, paper only, SPY and QQQ, never orders): spy0dte/flow. Fenced off like degen; runs after the orders.
  const flow = process.env.FLOW !== "no" ? new FlowShadow({ day, dir: DIR, log, bars: (s) => optCache[s] || null }) : null;
  const flowSafe = (f) => { if (!flow) return; try { f(); } catch (e) { log("flow_err", { err: String((e && e.message) || e).slice(0, 160) }); } };
  const degenSafe = async (f) => { if (!degen) return; try { await f(); } catch (e) { log("degen_err", { err: String((e && e.message) || e).slice(0, 160) }); } };

  const ld = new LiveDay({
    day, core, historyBeforeFirstBar: true, root: SYM, pickSym: (m) => (pickSym ? pickSym(m) : null), // pickSym is set further down (read when a mark arrives)
    markPrice: LIVE ? (vm) => (quoteCache[vm.sym] && quoteCache[vm.sym].ref) || null : null,
    onMark: (vm, r) => {
      const row = { day, time: vm.t, kind: { D: "white dot", A: "arrow", P: "pane arrow" }[vm.k], chart: vm.src, side: vm.s === "C" ? "call" : "put", contract: vm.sym,
        mark_price: vm.e, seen_at_tod: vm.seenAt, seen_late_min: vm.seenAt != null && vm.tod != null ? Math.max(0, vm.seenAt - vm.tod) : "", matched: r.matched.join("+"), taken: "", skip: r.skip || "", readings: vm.readings, raw: vm.raw, extras: null };
      Object.defineProperty(row, "vm", { value: vm, enumerable: false }); // mark price is final once the first bar after the mark is in
      rows.set(vm.id, row);
      log("mark", { t: vm.t, k: vm.k, src: vm.src, s: vm.s, sym: vm.sym, matched: r.matched, skip: r.skip || undefined });
    },
  });

  // RH BARS CHECK (Dec 15, log-only, never orders): Public's just-closed option bar is a flat 0-volume placeholder ~9 times in 10
  // (Dec 14), so option-chart marks (call/put pane arrows) and green-close entries reach the bot late. Each minute, after the
  // orders, read Robinhood's 1-min bars for the same two pane contracts and log whether the just-closed minute is there with a
  // real range, and how many seconds after the close. Only the Robinhood bot (it already holds the Robinhood session).
  const rhIds = {};
  // RH BARS (Dec 15 close, user: "run everything off Robinhood"): Public's just-closed option bar was a flat 0-volume placeholder on
  // 88% of 594 minutes (close off by 5.8% median, 15% p90); Robinhood's real bar is there ~8 s after the close (0.1 s call). The
  // Robinhood bot lays Robinhood's closed, non-interpolated 1-min bars (last 12 min) over Public's for every contract it reads, so
  // marks, green closes and bar checks see the real bar. Any error or a 3 s timeout leaves Public's bars as they were.
  const RH_BARS = LIVE && BROKER === "robinhood" && process.env.VIBE_RH_BARS !== "no";
  let rhOverlayLogged = 0;
  async function rhOverlay(syms) {
    if (!RH_BARS || !broker || !broker.mcp || !syms.length) return;
    try {
      const work = (async () => {
        for (const s of syms) if (!rhIds[s]) rhIds[s] = await broker.optionId(s);
        const r = await broker.mcp.call("get_option_historicals", { instrument_ids: syms.map((s) => rhIds[s]), start_time: new Date(Date.now() - 12 * 60000).toISOString(), interval: "minute" });
        const nowS = Math.floor(Date.now() / 1000), used = {};
        for (const s of syms) {
          const res = ((r && r.results) || []).find((x) => x.instrument_id === rhIds[s]);
          if (!res) continue;
          const cur = optCache[s] || [], off = cur.length ? String(cur[cur.length - 1].timestamp).slice(-6) : "-05:00";
          const byMin = new Map(cur.map((b) => [String(b.timestamp).slice(0, 16), b]));
          let n = 0;
          for (const b of res.bars || []) {
            if (b.interpolated) continue;
            const t = new Date(b.begins_at).getTime();
            if (!(t > 0) || t / 1000 + 60 > nowS) continue; // closed minutes only
            const local = new Date(t + parseInt(off.slice(0, 3), 10) * 3600000).toISOString().slice(0, 16);
            if (local.slice(11, 16) < "09:30" || local.slice(11, 16) > "15:59") continue;
            byMin.set(local, { timestamp: local + ":00" + off, open: +b.open_price, high: +b.high_price, low: +b.low_price, close: +b.close_price, volume: +b.volume || 1, src: "rh" });
            n++;
          }
          optCache[s] = [...byMin.values()].sort((a, b) => (String(a.timestamp) < String(b.timestamp) ? -1 : 1));
          used[s.slice(-9)] = n;
        }
        if (rhOverlayLogged++ < 3) log("rh_overlay", { bars_used: used, note: "Robinhood bars over Public's" });
      })();
      await Promise.race([work, sleep(3000)]);
    } catch (e) { log("rh_overlay_err", { err: String((e && e.message) || e).slice(0, 160) }); }
  }
  // PUBLIC BAR AUDIT (Dec 15 close, log-only): how long Public takes to fill a minute's option bar in. Per minute, for the contracts
  // read: is the just-closed bar (B) a flat 0-volume placeholder, and is the minute before (B-1) still one?
  const isFlat = (b) => b && +b.high === +b.low && +b.low === +b.close && !(+b.volume > 0);
  function pubBarAudit(syms, B) {
    try {
      const at = (sym, m) => (optCache[sym] || []).find((x) => { const t = coreT(x); return (((t % 86400) + 86400) % 86400) / 60 - 570 === m; });
      let flatB = 0, flatB1 = 0, n = 0;
      for (const sym of syms) { n++; if (isFlat(at(sym, B))) flatB++; if (isFlat(at(sym, B - 1))) flatB1++; }
      if (n) log("pub_bar_audit", { minute: B, contracts: n, flat_just_closed: flatB, flat_minute_before: flatB1, sec_after_close: mt ? secSince(mt.closeMs) : undefined });
    } catch (e) { /* log-only */ }
  }
  async function rhBarsCheck(B, ps, minute) {
    if (!LIVE || BROKER !== "robinhood" || !broker || !broker.mcp) return;
    try {
      const t0 = Date.now();
      const work = (async () => {
        for (const s of ps) if (!rhIds[s]) rhIds[s] = await broker.optionId(s);
        const start = new Date(Date.now() - 6 * 60000).toISOString();
        const r = await broker.mcp.call("get_option_historicals", { instrument_ids: ps.map((s) => rhIds[s]), start_time: start, interval: "minute" });
        const out = {};
        for (const s of ps) {
          const res = ((r && r.results) || []).find((x) => x.instrument_id === rhIds[s]);
          const bars = (res && res.bars) || [];
          const want = bars.find((b) => { const d = new Date(b.begins_at); return et(d).min - 570 === B; });
          const pub = (optCache[s] || []).slice(-1)[0];
          out[s.slice(-9)] = { rh: want ? [+want.open_price, +want.high_price, +want.low_price, +want.close_price, want.interpolated ? "interp" : "real"] : null,
            rh_last: bars.length ? bars[bars.length - 1].begins_at.slice(11, 16) : null,
            pub: pub ? [pub.timestamp.slice(11, 16), +pub.high, +pub.low, +pub.close, +pub.volume] : null };
        }
        return out;
      })();
      const out = await Promise.race([work, sleep(4000).then(() => "timeout")]);
      log("rh_bars", { minute, sec_after_close: mt ? secSince(mt.closeMs) : undefined, took_ms: Date.now() - t0, bars: out });
    } catch (e) { log("rh_bars_err", { err: String((e && e.message) || e).slice(0, 160) }); }
  }

  // ---------- live orders ----------
  let rest = null; // a resting 5%-under bid: { w, id, qty, limit }
  // TIMING (Dec 3, log-only): seconds after each minute's close that the bars came in, the bot decided and the order went in
  let mt = null, apiSeen = null;
  const secSince = (ms) => +((Date.now() - ms) / 1000).toFixed(1);
  const lastClose = (sym) => { const b = optCache[sym] || []; return b.length ? +b[b.length - 1].close : null; };
  // the account's total value (cash + open positions) on Public, for the half-and-half share
  const accountValue = async () => { const p = await api.portfolio(); const tv = +((p && p.totalAccountValue) ?? 0); return tv > 0 ? tv : ((p && p.equity) || []).reduce((a, e) => a + (+e.value || 0), 0); };
  let budgetNow = null; // this bot's share of the account, refreshed every minute (and before every buy)
  const refreshBudget = async () => { if (!SHARE) return null; budgetNow = LIVE ? (await accountValue()) * SHARE : st.balance * SHARE; return budgetNow; };
  const sizeFor = async (q, limit) => {
    const bp = await broker.optionsBuyingPower();
    if (!SHARE) return { qty: Math.min(q, MAX_C, Math.floor(bp / (limit * 100))), bp };
    const share = await refreshBudget(), cap = Math.min(bp, share); // half the account, never more than the cash that's free
    return { qty: Math.min(MAX_C, Math.floor(cap / (limit * 100))), bp: cap };
  };
  // STRIKE PICK (Dec 11): rulebook account.strike_steps = strikes to try, from ITM to OTM, relative to the mark's 1-OTM contract
  // (1 = one strike in the money = near the money, 0 = 1 OTM, -1 = 2 OTM ...). The first one whose price fits this bot's share wins.
  const STEPS = Array.isArray(rb.account.strike_steps) ? rb.account.strike_steps : null;
  const BAND = STEPS && rb.account.price_band && rb.account.price_band.max > 0 ? rb.account.price_band : null; // { max, min } (SPY Public bot)
  const priceOf = (sym) => { const q = quoteCache[sym]; if (q && q.ask > 0) return q.ask; const b = optCache[sym]; return b && b.length ? +b[b.length - 1].close : null; };
  const pickSym = STEPS ? (m) => {
    const cands = STEPS.map((st0) => shiftContract(m.contract, st0).sym);
    const budget = budgetNow == null ? Infinity : budgetNow;
    if (BAND) { // Dec 12: first strike out from near the money priced <= band.max; if that one is under band.min, the strike before it
      let prev = null;
      for (const s of cands) {
        const px = priceOf(s); if (!(px > 0)) continue;
        if (px * 0.95 <= BAND.max) return px * 0.95 >= BAND.min || !prev ? s : prev; // never under the floor when a dearer strike exists
        prev = s;
      }
      return cands[0]; // nothing priced yet
    }
    for (const s of cands) { const px = priceOf(s); if (px > 0 && px * 0.95 * 100 <= budget) return s; }
    return cands[0]; // nothing priced yet / nothing fits: the first choice (sizing will skip it if it can't be bought)
  } : null;
  const stepSyms = (close) => STEPS ? STEPS.flatMap((k) => [osi(day, "C", Math.floor(close) + 1 - k, null, SYM), osi(day, "P", Math.ceil(close) - 1 + k, null, SYM)]) : [];

  // tick: while waiting on a buy, keep watching the other open trade's +10% sell and stop
  async function waitFill(id, ms, tick = null) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) { const o = await broker.order(id); if (o.status === "FILLED") return o; if (["REJECTED", "CANCELLED"].includes(o.status)) return o; if (tick) await tick(); await sleep(tick && core.open.length ? OPEN_POLL_MS : 2500); }
    return broker.cancel(id); // FILLED / CANCELLED (filledQuantity says how much went through)
  }

  async function placeTP(p) {
    // RATCHET EXIT (Dec 11, SPY Public bot): no resting +10% sell. checkOne watches the bid: -stop until +arm, then the stop locks at
    // arm-5 and steps up 5 behind each new 5% high; out at cut_min if it never reaches +arm; hold_min max; 3:25 PM close.
    const X = rb.setups.find((s) => s.id === p.s.id).exit;
    // SPLIT + RATCHET (Dec 15, user: "selling one contract at 10% and the other on ratchet on everything"): with 2+ contracts, half
    // (rounded up) rests at +10% right after the fill; the rest rides the ratchet. The -stop, 30-min cut, clock and 3:25 close sell
    // whatever is still held (liveExit pulls the +10% sell first). One contract: the whole trade rides the ratchet, except where the
    // rulebook says runner_only (QQQ): there 1 contract keeps the plain +10% sell.
    if (X.ratchet && (!X.ratchet.runner_only || p.q >= 2)) {
      p.rat = { armed: false, best: -1e9, stopPx: p.fillPx * (1 - X.stop_pct / 100), lock: null };
      p.openedAt = Date.now();
      if (X.ratchet.take_all_pct && X.ratchet.fast_min) { // SPEED RULE (Dec 16 close): the +10% sell waits until we know the speed (checkOne)
        p.tpAll = true; p.tpLater = true;
        log("speed_rule", { sym: p.m.sym, note: `+${X.ratchet.be_pct}% within ${X.ratchet.fast_min} min = ride the trail, later = sell all at +${X.ratchet.take_all_pct}%` });
      } else if (X.ratchet.take_all_pct && !(X.ratchet.split_at_q && p.q >= X.ratchet.split_at_q)) { // TAKE PROFIT (split_at_q, Dec 16 close: 2+ contracts split instead, below) (Dec 16 close, user: "see profit take profit"): every contract rests at +take_all_pct;
        // the -stop / break-even floor (be_pct) / ratchet lock still watch the bid underneath it (liveExit pulls this sell first)
        p.tpPx = Math.ceil(p.fillPx * (1 + X.ratchet.take_all_pct / 100) * 100 - 1e-6) / 100; p.tpQ = p.q; p.tpAll = true;
        p.tpId = await broker.place({ symbol: p.m.sym, side: "SELL", type: "LIMIT", qty: p.tpQ, limit: p.tpPx, openClose: "CLOSE" });
        log("order_tp", { sym: p.m.sym, qty: p.tpQ, limit: p.tpPx, floor_at_pct: X.ratchet.be_pct, note: "all contracts" });
      } else if (p.q >= 2 && !X.ratchet.no_split) { // no_split (Dec 15, SPY Robinhood): every contract rides the trail
        p.tpPx = Math.ceil(p.fillPx * (1 + X.trim.at_pct / 100) * 100 - 1e-6) / 100; p.tpQ = Math.ceil(p.q / 2); p.split = true;
        p.tpId = await broker.place({ symbol: p.m.sym, side: "SELL", type: "LIMIT", qty: p.tpQ, limit: p.tpPx, openClose: "CLOSE" });
        log("order_tp", { sym: p.m.sym, qty: p.tpQ, limit: p.tpPx, runner: p.q - p.tpQ, runner_exit: "ratchet" });
      }
      log("ratchet_on", { sym: p.m.sym, qty: p.q - (p.tpQ || 0), fill: p.fillPx, stop: r2(p.rat.stopPx), arm_pct: X.ratchet.arm_pct });
      if (LIVE) shadows.push(newShadow(p, X));
      return;
    }
    p.tpPx = Math.ceil(p.fillPx * 1.1 * 100 - 1e-6) / 100;
    p.split = SPLIT_SETUPS.has(p.s.id) && p.q >= 2;
    p.tpQ = p.split ? Math.ceil(p.q / 2) : p.q;
    p.tpId = await broker.place({ symbol: p.m.sym, side: "SELL", type: "LIMIT", qty: p.tpQ, limit: p.tpPx, openClose: "CLOSE" });
    p.openedAt = Date.now();
    log("order_tp", { sym: p.m.sym, qty: p.tpQ, limit: p.tpPx, runner: p.split ? p.q - p.tpQ : undefined });
    if (LIVE) shadows.push(newShadow(p, X));
  }
  // one shadow per live trade (log-only). tp: Dec 15, on ratchet trades, what the plain +10% sell (or the stop) would have made.
  const newShadow = (p, X) => ({ setup: p.s.id, t: p.m.t, sym: p.m.sym, fill: p.fillPx, at: Date.now(), armed: false, stop: p.fillPx * (1 - X.stop_pct / 100), stopPct: X.stop_pct, best: 0, path: new Map(),
    extra: WEAK_SETUPS.has(p.s.id) ? { trail: { best: -1e9 }, red: {} } : null, tp: p.rat ? {} : null });

  // RATCHET SHADOW (Dec 3, log-only, no orders): what "at +10% lock the stop at +10%, then raise it 5% for every 5% gained" would
  // have done on each live trade, judged ONLY on the bid quotes this bot actually polls (so a brief +10% touch it doesn't see
  // stays un-armed, as it would live). Nov 3 - Dec 2 on 1-min bars: +10.5% per trade vs +6.6% selling at +10%, same losers,
  // but 49 of 120 winners only touched +10% briefly. One row per trade in ratchet_log.csv; the daily review grades it.
  const shadows = [];
  // WEAKNESS EXITS (Dec 3, user: "sell the instant you see weakness ... just on the strongest setups"), log-only, on WEAK_SETUPS:
  //   trail: once the polled bid is +10%, sell at the bid when it falls 5 points under the best bid seen (never under +10%)
  //   red:   once the polled bid is +10%, sell at the bid when a 1-min bar of the contract closes red (the first full bar after arming)
  const allDone = (x) => x.done && (!x.extra || (x.extra.trail.done && x.extra.red.done)) && (!x.tp || x.tp.done);
  const shadowsActive = () => shadows.some((x) => !allDone(x));
  const lastBar = (sym) => { const b = optCache[sym] || []; return b.length ? b[b.length - 1] : null; };
  const fin = (v, g, why, mins) => { v.done = true; v.pct = +g.toFixed(1); v.why = why; v.mins = Math.round(mins); };
  async function shadowTick(tod) {
    for (const x of shadows) {
      if (allDone(x)) continue;
      try {
        const q = await quote(x.sym).catch(() => null);
        if (!q || !(q.bid > 0)) continue;
        const g = (q.bid / x.fill - 1) * 100;
        // BID PATH (Dec 10, log-only): per minute since the fill, the lowest/highest bid and highest ask this bot polled (every ~2 s) -> bidpath_log.csv
        if (x.path) { const mk = Math.floor((Date.now() - x.at) / 60000); let c = x.path.get(mk); if (!c) { c = { bidLo: q.bid, bidHi: q.bid, askHi: q.ask, n: 0 }; x.path.set(mk, c); } c.bidLo = Math.min(c.bidLo, q.bid); c.bidHi = Math.max(c.bidHi, q.bid); c.askHi = Math.max(c.askHi, q.ask || 0); c.n++; }
        const mins = (Date.now() - x.at) / 60000, timeUp = mins >= 60 ? "60 min" : tod >= HARD_CLOSE ? "3:25 PM close" : null;
        if (!x.done) {
          x.best = Math.max(x.best, g);
          if (!x.armed && g >= RATCHET_ARM_PCT) { x.armed = true; x.armedAt = Date.now(); }
          if (x.armed) x.stop = Math.max(x.stop, x.fill * (1 + (5 * Math.floor(g / 5)) / 100));
          const why = q.bid <= x.stop ? (x.armed ? "ratchet stop" : `stop -${x.stopPct || 25}%`) : timeUp;
          if (why) { x.done = true; x.pct = +g.toFixed(1); x.why = why; x.mins = Math.round(mins); log("ratchet_shadow", { setup: x.setup, t: x.t, sym: x.sym, fill: x.fill, shadow_pct: x.pct, armed: x.armed, best_seen_pct: +x.best.toFixed(1), why, mins: x.mins }); }
        }
        if (x.tp && !x.tp.done) { // the plain exit: +10% resting sell (fills once the bid reaches it), else the stop / clock
          const why = g >= RATCHET_ARM_PCT ? "+10%" : g <= -x.stopPct ? `stop -${x.stopPct}%` : timeUp;
          if (why) { fin(x.tp, why === "+10%" ? RATCHET_ARM_PCT : g, why, mins); log("tp_shadow", { setup: x.setup, t: x.t, sym: x.sym, fill: x.fill, tp_pct: x.tp.pct, why, mins: x.tp.mins }); }
        }
        if (x.extra) {
          const T = x.extra.trail, R = x.extra.red;
          if (!T.done) {
            T.best = Math.max(T.best, g);
            if (!T.armed && g >= RATCHET_ARM_PCT) T.armed = true;
            const st = T.armed ? Math.max(RATCHET_ARM_PCT, T.best - 5) : -(x.stopPct || 25);
            const why = g <= st ? (T.armed ? "trail 5 off the high" : `stop -${x.stopPct || 25}%`) : timeUp;
            if (why) fin(T, g, why, mins);
          }
          if (!R.done) {
            const b = lastBar(x.sym);
            if (!R.armed && g >= RATCHET_ARM_PCT) { R.armed = true; R.from = b ? b.timestamp : ""; }
            let why = null;
            if (!R.armed && g <= -(x.stopPct || 25)) why = `stop -${x.stopPct || 25}%`;
            else if (R.armed && b && b.timestamp !== R.from && +b.close < +b.open) why = "first red 1-min bar";
            why = why || timeUp;
            if (why) fin(R, g, why, mins);
          }
          if (T.done && R.done && !x.extra.logged) { x.extra.logged = true; log("weakness_shadow", { setup: x.setup, t: x.t, sym: x.sym, fill: x.fill, trail_pct: T.pct, trail_why: T.why, red_pct: R.pct, red_why: R.why }); }
        }
      } catch (e) { log("ratchet_shadow_err", { sym: x.sym, err: String(e.message || e).slice(0, 120) }); }
    }
  }

  async function liveEnter(a) {
    const w = a.w, m = w.m, type = w.s.entry.type, p = a.p;
    if (rest && (core.slotsFull() || rest.w.m.sym === m.sym)) { // a resting bid is working and this entry takes the last slot: pull it first
      const o = await broker.cancel(rest.id), f = Math.round(+o.filledQuantity || 0);
      const was = rest; rest = null;
      if (f > 0) { core.entryFailed("the resting bid filled first", p); const rp = core.takeLive(was.w, +o.averagePrice, f, was.w.m.P.h.length); Object.assign(metaOf(rp), { limit: was.limit }); await placeTP(rp); return; }
    }
    const q = await quote(m.sym).catch(() => null);
    // Limit stays at the rule's price (+$0.01). Chasing to the ask was tested and dropped (Dec 2): on Nov 3 - Dec 2 bidding the ask
    // took 77 entries with 15 losers vs 66 with 6 at the rule's price, because it pays up for contracts that would have pulled back.
    // ask_vs_rule_pct is logged on every buy (where the market sat vs the rule's price when the order went in) to grade entries live.
    let limit = r2(type === "at_mark" ? m.e + 0.01 : (lastClose(m.sym) ?? a.px - 0.01) + 0.01);
    // FALLING-PRICE SKIP (Dec 3, user approved): a green-close / dip-then-green signal whose ask is already 10%+ under the rule's
    // price when the order goes in is failing. Nov 3 - Dec 2 (price 1 min after the rule's close): those signals won 4 of 8, under
    // the ~71% a +10/-25 exit needs. Skipping them: 58 entries, 2 lost, +509% vs 66, 6 lost, +447% (early half even, late half better).
    if ((type === "first_green_close" || type === "dip_then_green") && q && q.ask > 0 && q.ask <= limit * (1 - FALLING_SKIP_PCT / 100)) {
      const why = `price already ${(((1 - q.ask / limit)) * 100).toFixed(0)}% under the rule's $${limit} (ask $${q.ask})`;
      log("entry_skip", { setup: w.s.id, mark: m.t, sym: m.sym, why, quote: q });
      const row = rows.get(m.id); if (row) row.skip = (row.skip ? row.skip + " · " : "") + `${w.s.id}: ${why}`;
      return core.entryFailed(why, p);
    }
    // CHASE ONE CONTRACT (Dec 15, user: "I'd rather chase with one contract. Instead of two"): when the ask is over the rule's
    // price but within the cap, ONE contract buys at the ask and the rest bid the rule's price. Live Dec 1-14: orders that filled at
    // the rule's price won 5 of 9 on SPY (avg -6.9%) while the ones the price ran away from won 7 of 7. Over the cap: skip (as QQQ did).
    const ruleLim = limit;
    let chase = null;
    if (CHASE_MAX_PCT && (type === "first_green_close" || type === "dip_then_green") && q && q.ask > limit) {
      const over = (q.ask / limit - 1) * 100;
      if (over > CHASE_MAX_PCT) {
        const why = `price already ${over.toFixed(0)}% over the rule's $${limit} (ask $${q.ask}), cap ${CHASE_MAX_PCT}%`;
        log("entry_skip", { setup: w.s.id, mark: m.t, sym: m.sym, why, quote: q });
        const row = rows.get(m.id); if (row) row.skip = (row.skip ? row.skip + " · " : "") + `${w.s.id}: ${why}`;
        return core.entryFailed(why, p);
      }
      log("entry_chase", { setup: w.s.id, mark: m.t, sym: m.sym, rule: limit, ask: q.ask, over_pct: +over.toFixed(1), contracts: 1 });
      chase = r2(q.ask);
    }
    const capS = (w.s.size && w.s.size.max_contracts) || Infinity; // Dec 15: new setups trade 1 contract until proven
    const sz = await sizeFor(a.q, chase || limit), qty = Math.min(sz.qty, capS), bp = sz.bp;
    if (qty < 1) return core.entryFailed(`can't afford 1 contract at $${chase || limit} (buying power $${Math.round(bp)})`, p);
    const legs = chase ? [{ qty: 1, limit: chase, why: "chase" }, ...(qty > 1 ? [{ qty: qty - 1, limit: ruleLim, why: "rule" }] : [])] : [{ qty, limit: ruleLim, why: "rule" }];
    const tPlace = Date.now();
    for (const L of legs) {
      L.id = await broker.place({ symbol: m.sym, side: "BUY", type: "LIMIT", qty: L.qty, limit: L.limit, openClose: "OPEN" });
      log("order_buy", { setup: w.s.id, mark: m.t, sym: m.sym, qty: L.qty, limit: L.limit, leg: legs.length > 1 ? L.why : undefined, sec_after_close: mt ? secSince(mt.closeMs) : undefined, place_ms: Date.now() - tPlace, ask_vs_rule_pct: q && q.ask > 0 ? +(((q.ask / ruleLim) - 1) * 100).toFixed(1) : undefined, entry: type, quote: q });
    }
    // 40 s for every leg (the rule price is the next minute's; don't stall the bot), then pull what didn't fill
    const t0 = Date.now();
    for (;;) {
      for (const L of legs) if (!L.o || !["FILLED", "CANCELLED", "REJECTED"].includes(L.o.status)) L.o = await broker.order(L.id);
      if (legs.every((L) => ["FILLED", "CANCELLED", "REJECTED"].includes(L.o.status)) || Date.now() - t0 >= 40000) break;
      await checkPos(et().min - 570, p);
      await sleep(2500);
    }
    for (const L of legs) if (!["FILLED", "CANCELLED", "REJECTED"].includes(L.o.status)) L.o = await broker.cancel(L.id);
    let f = 0, cost = 0;
    for (const L of legs) { const n = Math.round(+L.o.filledQuantity || 0); L.f = n; f += n; cost += n * +L.o.averagePrice; }
    if (legs.length > 1) log("entry_legs", { setup: w.s.id, sym: m.sym, legs: legs.map((L) => ({ leg: L.why, qty: L.qty, limit: L.limit, filled: L.f, price: L.f ? +L.o.averagePrice : null })) });
    if (f < 1) { log("entry_cancel", { setup: w.s.id, mark: m.t, why: "not filled in 40 s" }); const row = rows.get(m.id); if (row) row.skip += ` · ${w.s.id}: not filled at $${chase || limit}`; return core.entryFailed("not filled in 40 s", p); }
    const avgPx = r2(cost / f);
    core.confirmEntry(avgPx, f, p, et().min - 570 - m.tod); // bar stop judged only on bars after the real fill (late marks)
    Object.assign(metaOf(p), { limit: ruleLim, spreadIn: q && q.spread });
    log("entry_fill", { setup: w.s.id, sym: m.sym, qty: f, price: avgPx, fill_s: secSince(tPlace) });
    await placeTP(p);
  }

  // a resting 5%-under bid for the best bid_under watch, when nothing is open
  async function workRest(T) {
    if (core.slotsFull() || rest) return;
    for (const w of core.activeRests().sort((a, b) => a.pr - b.pr)) {
      if (core.restSkip(w, T)) continue;
      // 5% under the mark's price. A mark that reached the bot late (Dec 4 QQQ: a pane mark seen 2 bars late, the put had run ~20%)
      // would otherwise be priced off the live quote and chase the run: never bid above 5% under the option's close at the mark minute.
      const ruleE = closeAt(w.m.sym, w.m.tod), base = ruleE > 0 && ruleE < w.m.e ? ruleE : w.m.e;
      let limit = Math.floor(base * (1 - (w.s.entry.under_pct || 5) / 100) * 100 + 1e-6) / 100;
      if (base !== w.m.e) log("rest_late_mark", { setup: w.s.id, mark: w.m.t, sym: w.m.sym, live_price: w.m.e, mark_close: ruleE, limit, note: "late mark: bid at the rule's price, not the run-up" });
      // MOVING = BUY 1 AT THE ASK (Dec 15, user: "Change it now"): a bid 5% under the mark never fills when the option is already
      // running away (Dec 14 QQQ 639P and SPY 708C ran +40-160% from the bid; Dec 15 QQQ 633P sat 21% under the market). When the ask is
      // already 3%+ over the mark's price and within the chase cap, 1 contract buys at the ask; further over, skip. Near the mark price
      // (a calm dip) the 5%-under bid stays. Dec 1-14 logged decisions: calm days +$93 vs +$91 now, fast days +$358 vs +$55 (per contract).
      const q = CHASE_MAX_PCT ? await quote(w.m.sym).catch(() => null) : null;
      let chase = false;
      if (q && q.ask > 0 && q.ask >= base * (1 + REST_MOVING_PCT / 100)) {
        const over = (q.ask / base - 1) * 100;
        if (over > CHASE_MAX_PCT) {
          const why = `price already ${over.toFixed(0)}% over the mark's $${r2(base)} (ask $${q.ask}), cap ${CHASE_MAX_PCT}%`;
          w.state = "done"; log("rule_skip", { setup: w.s.id, mark: w.m.t, sym: w.m.sym, why, quote: q });
          const row = rows.get(w.m.id); if (row) row.skip = (row.skip ? row.skip + " · " : "") + `${w.s.id}: ${why}`;
          continue;
        }
        chase = true; limit = r2(q.ask);
        log("rest_chase", { setup: w.s.id, mark: w.m.t, sym: w.m.sym, mark_price: r2(base), ask: q.ask, over_pct: +over.toFixed(1), contracts: 1 });
      }
      const size = w.s.size.base === "full" ? 1 : 0.5;
      const q0 = SHARE ? MAX_C : Math.floor((st.balance * rb.account.size_pct_of_account * size) / (limit * 100));
      const qty = Math.min((await sizeFor(q0, limit)).qty, (w.s.size && w.s.size.max_contracts) || Infinity, chase ? 1 : Infinity);
      if (qty < 1) continue;
      const id = await broker.place({ symbol: w.m.sym, side: "BUY", type: "LIMIT", qty, limit, openClose: "OPEN" });
      w.restId = id; rest = { w, id, qty, limit, base, chased: chase, t: Date.now(), qt: Date.now(), q: q || await quote(w.m.sym).catch(() => null) };
      log("order_buy_rest", { setup: w.s.id, mark: w.m.t, sym: w.m.sym, qty, limit, note: chase ? "moving: 1 at the ask" : "5% under the mark, 5 min" });
      return;
    }
  }
  async function checkRest() {
    if (!rest) return;
    const w = rest.w;
    let o = await broker.order(rest.id), timedOut = false;
    // RECHECK WHILE RESTING (Dec 15, user: "Sure thing"): a 5%-under bid placed on a calm dip, then the option runs (SPY 695C 11:40:
    // bid $1.42, ask $1.60 a minute later). Every 10 s: once the ask is 3%+ over the mark's price (within the chase cap), pull the bid
    // and buy 1 at the ask. Dec 1-14 resting bids: +$23 (2 more fills, both won), calm days unchanged.
    if (REST_RECHECK && o.status !== "FILLED" && !rest.chased && CHASE_MAX_PCT && w.state !== "done" && !core.slotsFull() && Date.now() - rest.t <= REST_MAX_MS && Date.now() - rest.qt >= 10000) {
      rest.qt = Date.now();
      const q = await quote(w.m.sym).catch(() => null);
      const over = q && q.ask > 0 && rest.base > 0 ? (q.ask / rest.base - 1) * 100 : null;
      if (over != null && over >= REST_MOVING_PCT && over <= CHASE_MAX_PCT) {
        o = await broker.cancel(rest.id);
        if (o.status !== "FILLED" && !(Math.round(+o.filledQuantity || 0) > 0)) {
          const id = await broker.place({ symbol: w.m.sym, side: "BUY", type: "LIMIT", qty: 1, limit: r2(q.ask), openClose: "OPEN" });
          log("rest_chase", { setup: w.s.id, mark: w.m.t, sym: w.m.sym, mark_price: r2(rest.base), ask: q.ask, over_pct: +over.toFixed(1), contracts: 1, note: "bid was resting; the option ran: 1 at the ask" });
          w.restId = id; Object.assign(rest, { id, qty: 1, limit: r2(q.ask), chased: true, q });
          o = await broker.order(id);
        }
      }
    }
    if (o.status !== "FILLED" && (w.state === "done" || core.slotsFull() || (timedOut = Date.now() - rest.t > REST_MAX_MS))) o = await broker.cancel(rest.id); // window over (or the slots filled, or 5.5 min on the clock: Dec 15 a QQQ bid sat 8 min)
    const f = Math.round(+o.filledQuantity || 0);
    if (o.status === "FILLED" || (f > 0 && o.status === "CANCELLED")) {
      const r = rest; rest = null;
      if (core.slotsFull()) throw new Error("a resting bid filled while the trade slots were full");
      const rp = core.takeLive(w, +o.averagePrice, f, w.m.P.h.length);
      Object.assign(metaOf(rp), { limit: r.limit, spreadIn: r.q && r.q.spread });
      log("entry_fill", { setup: w.s.id, sym: w.m.sym, qty: f, price: +o.averagePrice, from: "resting bid" });
      const row = rows.get(w.m.id); if (row) row.taken = w.s.id;
      for (const o of w.twins || []) { const why = `same signal as the ${w.m.t} ${w.m.src || "dot"} mark, already bought`; log("rule_skip", { setup: o.s.id, mark: o.m.t, sym: o.m.sym, why }); const r2w = rows.get(o.m.id); if (r2w) r2w.skip = (r2w.skip ? r2w.skip + " · " : "") + `${o.s.id}: ${why}`; }
      await placeTP(rp);
    } else if (["CANCELLED", "REJECTED"].includes(o.status)) {
      // Robinhood refused or cancelled the bid itself (Dec 1: it did both, with no reason): skip THIS entry, keep watching the day
      rest = null;
      if (w.state !== "done") { w.state = "done"; const row = rows.get(w.m.id); if (row) row.skip = (row.skip ? row.skip + " · " : "") + `${w.s.id}: ` + (timedOut ? "not filled in 5.5 min" : `${BROKER === "public" ? "Public" : "Robinhood"} ${o.status.toLowerCase()} the bid`); }
      log(timedOut ? "rest_timeout" : "entry_refused", { setup: w.s.id, mark: w.m.t, status: o.status, reason: timedOut ? "not filled in 5.5 min" : o.rejectReason || o.raw_state || "", note: "skipped this entry; still trading today" });
    }
  }

  // sell everything held (marketable limit at the bid), after pulling the +10% sell
  async function liveExit(p, why, j) {
    if (!p || p.pending || !core.open.includes(p)) return;
    let left = p.q, got = 0, value = 0;
    if (p.stopId) { // the resting trail stop: pull it first and count anything it already sold
      const o = await broker.cancel(p.stopId); const sid = p.stopId; p.stopId = null;
      const f = Math.round(+o.filledQuantity || 0);
      log(f > 0 ? "stop_order_filled" : "stop_order_cancelled", { sym: p.m.sym, id: sid, stop: p.stopOrderPx, qty: f || undefined, price: f > 0 ? +o.averagePrice : undefined, why });
      if (f > 0) { got += f; value += f * +o.averagePrice; left -= f; }
    }
    if (p.maxGap != null) log("check_gap_max", { sym: p.m.sym, sec: +(p.maxGap / 1000).toFixed(1) });
    if (p.half) { got += p.half.qty; value += p.half.qty * p.half.px; left -= p.half.qty; why = `+10% half, runner ${why}`; }
    if (left <= 0 && got > 0) { if (p.tpId) { await broker.cancel(p.tpId).catch(() => null); p.tpId = null; } return booked(p, value / got, why, j); }
    if (p.tpId) {
      const o = await broker.cancel(p.tpId); p.tpId = null;
      const f = Math.round(+o.filledQuantity || 0);
      if (f > 0) { got += f; value += f * +o.averagePrice; left -= f; }
      if (left <= 0) return booked(p, value / got, p.tpAll ? `+${(rb.setups.find((s) => s.id === p.s.id).exit.ratchet || {}).take_all_pct || 10}%` : `+${rb.setups[0].exit.trim.at_pct}%`, j);
    }
    const q0 = await quote(p.m.sym).catch(() => null);
    for (let tries = 0; tries < 8 && left > 0; tries++) {
      const q = await quote(p.m.sym).catch(() => null);
      const limit = r2(Math.max(0.01, (q && q.bid) || lastClose(p.m.sym) * 0.97 || 0.01));
      const id = await broker.place({ symbol: p.m.sym, side: "SELL", type: "LIMIT", qty: left, limit, openClose: "CLOSE" });
      log("order_sell", { sym: p.m.sym, qty: left, limit, why });
      const o = await waitFill(id, 4000), f = Math.round(+o.filledQuantity || 0);
      if (f > 0) { got += f; value += f * +o.averagePrice; left -= f; }
    }
    if (left > 0) throw new Error(`could not sell ${left} ${p.m.sym}`);
    metaOf(p).spreadOut = q0 && q0.spread;
    return booked(p, value / got, why, j);
  }
  function booked(p, px, why, j) { core.exitFilled(px, why, j, p); }

  // the resting trail stop (see STOP_ORDERS): place it, or cancel and re-place it at the new lock. Returns "filled" when the old one
  // already sold (the caller books it through liveExit). Refused: logged, and tried again at the next lock step.
  async function moveStop(p, px) {
    const qty = p.q - (p.half ? p.half.qty : p.tpId ? p.tpQ : 0);
    if (qty <= 0) return null;
    if (p.stopId) {
      const o = await broker.cancel(p.stopId).catch((e) => { log("stop_order_err", { sym: p.m.sym, step: "cancel", err: String(e.message || e).slice(0, 160) }); return null; });
      if (!o) return null; // couldn't confirm the cancel: leave it resting, try again next check
      if (+o.filledQuantity > 0) return "filled";
      p.stopId = null;
    }
    try {
      p.stopId = await broker.place({ symbol: p.m.sym, side: "SELL", type: "STOP", qty, stop: px, openClose: "CLOSE" });
      const first = p.stopOrderPx == null; p.stopOrderPx = px;
      log(first ? "stop_order_placed" : "stop_order_moved", { sym: p.m.sym, qty, stop: px, lock_pct: p.rat.lock });
      const o = await broker.order(p.stopId).catch(() => null);
      if (o && o.status === "REJECTED") { log("stop_order_refused", { sym: p.m.sym, stop: px, reason: o.rejectReason || "", note: "polled stop stays on; retried at the next lock step" }); p.stopId = null; p.stopOrderPx = null; p.stopRefusedLock = p.rat.lock; }
    } catch (e) { p.stopId = null; p.stopOrderPx = null; p.stopRefusedLock = p.rat.lock; log("stop_order_refused", { sym: p.m.sym, stop: px, err: String(e.message || e).slice(0, 160), note: "polled stop stays on; retried at the next lock step" }); }
    return null;
  }

  // every open trade: its +10% sell, the -25% stop on the live bid, the 60-min clock, the 3:25 close (skip: the one being bought)
  async function checkPos(tod, skip = null) {
    for (const p of core.open.slice()) if (p !== skip && !p.pending && !p.exiting) await checkOne(p, tod);
  }
  async function checkOne(p, tod) {
    if (p.rat) {
      const X = rb.setups.find((s) => s.id === p.s.id).exit, R = X.ratchet, A = p.rat, mins = (Date.now() - p.openedAt) / 60000;
      const nowMs = Date.now(); if (p.lastCheck) p.maxGap = Math.max(p.maxGap || 0, nowMs - p.lastCheck); p.lastCheck = nowMs;
      // the resting trail stop went off at the broker: book it (liveExit pulls the rest and counts its fill). Its status is read every
      // 10 s, or every check once the last bid seen was within 3% of the stop (one broker call per second per trade is too many).
      if (p.stopId && (nowMs - (p.stopPolled || 0) >= 10000 || (p.lastBid && p.lastBid <= p.stopOrderPx * 1.03))) {
        p.stopPolled = nowMs;
        const so = await broker.order(p.stopId).catch(() => null);
        if (so && (so.status === "FILLED" || +so.filledQuantity > 0)) { p.exiting = true; return liveExit(p, `ratchet +${A.lock}% (stop order)`); }
      }
      if (p.tpId) { // the +10% half (split): once it fills, only the runner is left on the ratchet
        const o = await broker.order(p.tpId);
        if (o.status === "FILLED" && p.tpAll) { p.tpId = null; const q = await quote(p.m.sym).catch(() => null); metaOf(p).spreadOut = q && q.spread; return booked(p, +o.averagePrice, `+${R.take_all_pct}%`, p.m.P.h.length - 1); }
        if (o.status === "FILLED") { p.tpId = null; p.half = { qty: p.tpQ, px: +o.averagePrice }; log("split_half_sold", { sym: p.m.sym, qty: p.tpQ, price: +o.averagePrice, runner: p.q - p.tpQ, note: "runner rides the ratchet" });
          // the half filled at +10%: the runner's ratchet is armed from there (stop locks +5%) even if this bot never polled a +10% bid
          A.best = Math.max(A.best, (+o.averagePrice / p.fillPx - 1) * 100); if (!A.armed) { A.armed = true; log("ratchet_armed", { sym: p.m.sym, via: "+10% half filled", gain_pct: r2(A.best) }); } }
      }
      const q = await quote(p.m.sym).catch(() => null);
      if (q && q.bid > 0) {
        const g = (q.bid / p.fillPx - 1) * 100; p.lastBid = q.bid;
        A.best = Math.max(A.best, g);
        // FLOOR (Dec 16 close, user: "once we go past 5-10 ... a very hard floor to not go red"): once the bid is +be_pct (7%), the stop
        // moves to the fill (break-even); at +arm (10%) the ratchet locks +5% and steps up as before. A watched stop: a fast drop can sell a little under.
        if (R.be_pct && !A.be && g >= R.be_pct) { A.be = true; A.stopPx = Math.max(A.stopPx, p.fillPx); log("ratchet_floor", { sym: p.m.sym, bid: q.bid, gain_pct: r2(g), stop: r2(A.stopPx), mins: r2(mins) });
          // SPEED RULE (Dec 16 close, user: "the speed at which it reaches 7%. Right away prolly got more juice. Takes a while ... prolly take it"):
          // +be_pct within fast_min minutes of the fill = ride the floor + trail; slower = every contract rests a +take_all_pct sell now
          if (p.tpLater) { p.tpLater = false;
            if (mins <= R.fast_min) log("speed_fast", { sym: p.m.sym, mins: r2(mins), note: "rides the trail" });
            else { p.tpPx = Math.ceil(p.fillPx * (1 + R.take_all_pct / 100) * 100 - 1e-6) / 100; p.tpQ = p.q;
              p.tpId = await broker.place({ symbol: p.m.sym, side: "SELL", type: "LIMIT", qty: p.tpQ, limit: p.tpPx, openClose: "CLOSE" });
              log("speed_slow", { sym: p.m.sym, mins: r2(mins), note: `sell all at +${R.take_all_pct}%`, limit: p.tpPx }); } } }
        if (!A.armed && g >= R.arm_pct) { A.armed = true; log("ratchet_armed", { sym: p.m.sym, bid: q.bid, gain_pct: r2(g) }); }
        if (A.armed) { const lock = R.step_pct * Math.floor(A.best / R.step_pct) - R.step_pct; if (A.lock == null || lock > A.lock) { A.lock = lock; A.stopPx = Math.max(A.stopPx, p.fillPx * (1 + lock / 100)); log("ratchet_lock", { sym: p.m.sym, best_pct: r2(A.best), lock_pct: lock, stop: r2(A.stopPx) }); } }
        if (q.bid <= A.stopPx) { p.exiting = true; return liveExit(p, A.armed ? `ratchet +${A.lock}%` : A.be ? "floor 0%" : `stop -${X.stop_pct}%`); }
        if (A.armed && STOP_ORDERS && r2(A.stopPx) !== p.stopOrderPx && p.stopRefusedLock !== A.lock) { const r = await moveStop(p, r2(A.stopPx)); if (r === "filled") { p.exiting = true; return liveExit(p, `ratchet +${A.lock}% (stop order)`); } }
      }
      if (!A.armed && !A.be && R.cut_min && mins >= R.cut_min) { p.exiting = true; return liveExit(p, `${R.cut_min} min, never +${R.be_pct || R.arm_pct}%`); }
      if (mins >= (X.hold_min || 60) + 2) { p.exiting = true; return liveExit(p, `${X.hold_min || 60} min (clock)`); }
      if (tod >= HARD_CLOSE) { p.exiting = true; return liveExit(p, "3:25 PM close"); }
      return;
    }
    if (p.tpId) {
      const o = await broker.order(p.tpId);
      if (o.status === "FILLED") {
        p.tpId = null;
        if (!p.split) { const q = await quote(p.m.sym).catch(() => null); metaOf(p).spreadOut = q && q.spread; return booked(p, +o.averagePrice, "+10%", p.tpSeen ?? p.m.P.h.length - 1); }
        const b = lastBar(p.m.sym); p.half = { qty: p.tpQ, px: +o.averagePrice }; p.runFrom = b ? b.timestamp : "";
        log("split_half_sold", { sym: p.m.sym, qty: p.tpQ, price: +o.averagePrice, runner: p.q - p.tpQ, note: "runner sells on the first red 1-min bar or back at the fill" });
      }
    }
    if (p.half) { // the runner: first red 1-min bar after the half sold, or the bid back at the fill
      const q = await quote(p.m.sym).catch(() => null), b = lastBar(p.m.sym);
      if (q && q.bid > 0 && q.bid <= p.fillPx) { p.exiting = true; return liveExit(p, "back to the fill"); }
      if (b && b.timestamp !== p.runFrom && +b.close < +b.open) { p.exiting = true; return liveExit(p, "first red 1-min bar"); }
      if (p.openedAt && Date.now() - p.openedAt > 62 * 60000) { p.exiting = true; return liveExit(p, "60 min (clock)"); }
      if (tod >= HARD_CLOSE) { p.exiting = true; return liveExit(p, "3:25 PM close"); }
      return;
    }
    // the -25% stop on the live bid, every few seconds (the bar check alone sold at -35% on Dec 1)
    const stopPx = p.fillPx * (1 - rb.setups.find((s) => s.id === p.s.id).exit.stop_pct / 100);
    const q = await quote(p.m.sym).catch(() => null);
    if (q && q.bid > 0 && q.bid <= stopPx) { p.exiting = true; log("stop_hit", { sym: p.m.sym, bid: q.bid, stop: +stopPx.toFixed(2), note: "bid at/under the stop" }); return liveExit(p, `stop -${Math.round((1 - stopPx / p.fillPx) * 100)}%`); }
    if (p.openedAt && Date.now() - p.openedAt > 62 * 60000) return liveExit(p, "60 min (clock)");
    if (tod >= HARD_CLOSE) return liveExit(p, "3:25 PM close");
  }

  async function handle(a) {
    const row = a.w && rows.get(a.w.m.id);
    if (a.type === "skip") {
      if (row) row.skip = (row.skip ? row.skip + " · " : "") + `${a.w.s.id}: ${a.why}`;
      // Dec 10 (log-only): also in the day's log. marks_log.csv is only written when the run ends; on Dec 10 GitHub's 6-hour job
      // limit cut the run off at 3:11 PM, so every reason a matched setup wasn't bought was lost. The .jsonl is committed even then.
      log("rule_skip", { setup: a.w.s.id, mark: a.w.m.t, sym: a.w.m.sym, why: a.why });
      return;
    }
    if (a.type === "enter") {
      if (row) row.taken = a.w.s.id;
      meta.set(mkey(a.w.m, a.w.s.id), { m: a.w.m, limit: r2(a.px) });
      if (!LIVE) {
        const q = await quote(a.w.m.sym).catch(() => null);
        meta.get(mkey(a.w.m, a.w.s.id)).spreadIn = q && q.spread;
        // HONEST PAPER FILL (Dec 22, user approved): same price checks as liveEnter, on the quote at order time. bid_under is left to
        // the bars (the core only enters once a bar touched the bid). No quote = the rule's price, as before.
        const type = a.w.s.entry.type;
        if (type !== "bid_under" && q && q.ask > 0 && core.open.includes(a.p)) {
          const rule = r2(a.px), green = type === "first_green_close" || type === "dip_then_green", over = (q.ask / rule - 1) * 100;
          const why = green && q.ask <= rule * (1 - FALLING_SKIP_PCT / 100) ? `price already ${(-over).toFixed(0)}% under the rule's $${rule} (ask $${q.ask})`
            : over > 0 && !(green && CHASE_MAX_PCT && over <= CHASE_MAX_PCT) ? `not filled: ask $${q.ask} over the $${rule} limit` : null;
          if (why) {
            log("entry_skip", { setup: a.w.s.id, mark: a.w.m.t, sym: a.w.m.sym, why, quote: q });
            if (row) { row.taken = ""; row.skip = (row.skip ? row.skip + " · " : "") + `${a.w.s.id}: ${why}`; }
            return core.entryFailed(why, a.p);
          }
          a.p.px = a.p.fillPx = q.ask;
        }
        log("order_buy_DRY", { setup: a.w.s.id, mark: a.w.m.t, sym: a.w.m.sym, qty: a.q, limit: r2(a.px), entry: a.w.s.entry.type, quote: q });
        log("order_tp_DRY", { sym: a.w.m.sym, qty: a.q, limit: Math.ceil(a.p.fillPx * 1.1 * 100 - 1e-6) / 100 });
        return;
      }
      return liveEnter(a);
    }
    if (a.type === "exit") {
      if (!LIVE) { const q = await quote(a.p.m.sym).catch(() => null); metaOf(a.p).spreadOut = q && q.spread; log("order_sell_DRY", { why: a.why, px: a.px, sym: a.p.m.sym }); const tr = st.trades.slice().reverse().find((t) => t.id === a.p.m.id && t.setup === a.p.s.id); if (tr) tr.spreadOut = q && q.spread; return; }
      return liveExit(a.p, a.why, a.j);
    }
  }

  // ---------- main loop ----------
  const endMin = half ? 12 * 60 + 55 : 15 * 60 + 26;
  let lastBarT = 0, error = null, sawToday = false;
  while (et().min < 9 * 60 + 25) await sleep(5000);
  log("watching", { entries: "9:45 AM - 1:00 PM", marks_logged_until: "3:00 PM" });
  while (et().min < endMin) {
    try {
      const nowReal = Math.floor(Date.now() / 1000), t = et();
      if (t.min >= 9 * 60 + 31 && t.sec >= 3 && Math.floor(nowReal / 60) * 60 - 60 > lastBarT) {
        await guard();
        const spy = closedOnly(await api.bars(SYM, "EQUITY"), nowReal).filter((b) => b.timestamp.slice(0, 10) === day);
        if (!spy.length && t.min >= 9 * 60 + 45) { log("market_closed", { note: "no SPY bars for today" }); break; }
        const last = spy[spy.length - 1];
        if (last && Math.floor(Date.parse(last.timestamp) / 1000) > lastBarT) {
          sawToday = true; lastBarT = Math.floor(Date.parse(last.timestamp) / 1000);
          mt = { closeMs: (lastBarT + 60) * 1000 }; mt.spy_s = secSince(mt.closeMs);
          const hm = last.timestamp.slice(11, 16).split(":").map(Number), B = hm[0] * 60 + hm[1] - 570, close = +last.close;
          gex.tick();
          if (chain) { try { chain.tick(B, close); } catch (e) {} }
          if (B >= 10 && (B <= MARKS_UNTIL || core.open.length || core.watches.some((w) => w.state === "watching") || (flow && B <= FLOW_UNTIL && flow.active()))) {
            const ps = [osi(day, "C", Math.floor(close) + 1, null, SYM), osi(day, "P", Math.ceil(close) - 1, null, SYM)];
            const pane = {};
            // SWING BREAK (Dec 16): from 11:50 the bot also pulls the 1-ITM call and put, so a swing mark has its contract's bars and quote
            const sws = ld.swing && B >= 140 && B <= MARKS_UNTIL ? [osi(day, "C", Math.floor(close) + 1 - ld.swing.steps, null, SYM), osi(day, "P", Math.ceil(close) - 1 + ld.swing.steps, null, SYM)] : [];
            const fr = await fetchFresh([...new Set([...(B <= MARKS_UNTIL ? ps : []), ...sws, ...(STEPS && B <= MARKS_UNTIL ? stepSyms(close).slice(0, 2) : []), ...ld.needSyms(), ...shadows.filter((x) => x.extra && !allDone(x)).map((x) => x.sym), ...(degen ? degen.needSyms() : []), ...(flow ? flow.needSyms() : [])])], B);
            if (B <= MARKS_UNTIL) for (const s of ps) pane[s] = optCache[s];
            // PANE BARS (Dec 11, log-only): the last bar of each pane contract as the bot saw it when it read the marks. QQQ's 10:51
            // call pane mark is in the saved bars but never printed live (next minute the pane moved a strike up); this shows whether
            // Public's just-closed bar was still partial. Compare with the saved bars after the close.
            if (B <= MARKS_UNTIL) log("pane_bars", Object.fromEntries(ps.map((s) => { const b = (optCache[s] || []).slice(-1)[0]; return [s.slice(-9), b ? [b.timestamp.slice(11, 16), +b.open, +b.high, +b.low, +b.close, +b.volume] : null]; })));
            mt.opt_s = secSince(mt.closeMs);
            if (fr.waitedSec >= 15) log("option_bars_slow", { minute: last.timestamp.slice(11, 16), waitedSec: fr.waitedSec, missing: fr.missing });
            await guard();
            if (LIVE && B <= MARKS_UNTIL) for (const s of [...ps, ...sws]) quoteCache[s] = await quote(s).catch(() => null);
            if (STEPS && B <= MARKS_UNTIL) { // prices of every strike the pick may choose, both sides, and this bot's share of the account
              const cs = stepSyms(close).filter((s) => !ps.includes(s));
              try { const Q = await api.quotes(cs, "OPTION"); for (const s of cs) { const q = Q[s]; if (q && q.outcome === "SUCCESS") { const bid = +q.bid || 0, ask = +q.ask || 0; quoteCache[s] = { bid, ask, ref: bid > 0 && ask > 0 ? (bid + ask) / 2 : +q.last || 0, spread: r2(ask - bid) }; } } } catch (e) { log("strike_quotes_err", { err: String(e.message || e).slice(0, 120) }); }
              await refreshBudget().catch(() => null);
            }
            spyNow = spy; paneNow = pane;
            const { fresh, acts } = B <= MARKS_UNTIL ? ld.onBar(B, spy, pane, (s) => optCache[s] || null) : stepOnly(B);
            mt.decide_s = secSince(mt.closeMs);
            // orders first (Dec 3): the logged-only extras below take ~12 API calls; they used to run before the buy went in
            for (const a of acts) await handle(a);
            if (acts.length || fresh.length) { // one timing line per minute that had a new mark or an order (log-only)
              const S = api.stats || {}, P = apiSeen || {}, d = (k) => (S[k] || 0) - (P[k] || 0);
              log("timing", { minute: last.timestamp.slice(11, 16), spy_s: mt.spy_s, opt_s: mt.opt_s, decide_s: mt.decide_s, orders_done_s: secSince(mt.closeMs), opt_tries: fr.tries, acts: acts.map((a) => a.type).join(",") || undefined,
                public_since_last: { calls: d("calls"), http429: d("http429"), http5xx: d("http5xx"), netErr: d("netErr"), waitMs: d("waitMs"), avgMs: d("calls") ? Math.round(d("ms") / d("calls")) : undefined } });
              apiSeen = { ...S };
            }
            if (LIVE) { await workRest(B - 1); await checkRest(); }
            await guard();
            // logged-only extras for the new marks
            if (fresh.length) {
              const mk = await X.marketExtras(api, day, close, B, closedOnly, nowReal, mcache, SYM).catch((e) => ({ err: String(e.message).slice(0, 80) }));
              const gx = gex.levels(close);
              if (chain) await chain.wait(4000).catch(() => null);
              for (const vm of fresh) { const row = rows.get(vm.id); if (!row) continue; let ch = null; try { ch = X.chartExtras(day, vm, spy, pane, (s) => optCache[s] || null); } catch (e) { ch = { err: String(e.message).slice(0, 80) }; } let cx = null; try { cx = chain ? chain.stamp(row.contract, row.side) : null; } catch (e) {} try { const b = biasNow(); if (b) cx = { ...(cx || {}), bias_bull: b.bull, bias_bear: b.bear, bias_signs: Object.entries(b.signs).map(([k, v]) => `${k}:${v == null ? "na" : v}`).join(" "), vwap: b.vwap }; } catch (e) {} row.extras = { ...ch, gex: gx, ...mk, chain: cx }; }
            }
            await guard();
            if (B <= MARKS_UNTIL) await rhBarsCheck(B, ps, last.timestamp.slice(11, 16));
            for (const vm of fresh) if (vm.tod >= ld.tradeFrom) await degenSafe(() => degen.onMark(vm));
            if (B <= FLOW_UNTIL) flowSafe(() => flow.onBar(B, ps));
          }
          saveState(st);
        }
      } else if (LIVE && (core.open.length || rest)) { await checkRest(); await checkPos(t.min - 570); }
      if (LIVE && shadowsActive()) await shadowTick(et().min - 570);
      if (degen && degen.active()) await degenSafe(() => degen.tick(et().min - 570, ld.kills || []));
    } catch (e) {
      error = String((e && e.stack) || e);
      log("ERROR", { err: error.slice(0, 600) });
      try { await flattenAll("error: closing everything and stopping for the day"); }
      catch (e2) { log("FLATTEN_FAILED", { err: String(e2.message || e2).slice(0, 400), note: "CHECK YOUR ROBINHOOD ACCOUNT" }); }
      st.halt = "error";
      break;
    }
    const tod = et().min - 570;
    if (tod > MARKS_UNTIL && !core.open.length && !rest && !core.watches.some((w) => w.state === "watching") && !(degen && degen.active()) && !(flow && tod <= FLOW_UNTIL && flow.active())) break;
    await sleep(LIVE && core.open.length ? OPEN_POLL_MS : (LIVE && (rest || shadowsActive())) || (degen && degen.active()) ? 2000 : 5000);
  }
  for (const x of shadows) for (const v of [...(x.extra ? [x.extra.trail, x.extra.red] : []), ...(x.tp ? [x.tp] : [])]) if (!v.done) { v.done = true; v.why = "bot stopped"; v.pct = ""; }
  for (const x of shadows) if (!x.done) { x.done = true; x.why = "bot stopped"; x.pct = ""; log("ratchet_shadow", { setup: x.setup, t: x.t, sym: x.sym, fill: x.fill, armed: x.armed, best_seen_pct: +x.best.toFixed(1), why: x.why }); }
  if (core.open.length || rest) { try { await flattenAll("end of the run"); } catch (e) { log("FLATTEN_FAILED", { err: String(e.message || e), note: "CHECK YOUR ROBINHOOD ACCOUNT" }); } }
  saveState(st);
  const dayRows = [...rows.values()];
  if (chain) await chain.finish();
  writeMarksLog(dayRows);
  writeTrades(st);
  writeRatchetLog(day, shadows, st);
  writeSummary({ day, live: LIVE, st, events, rows: dayRows, error, sawToday });
  flowSafe(() => { const md = flow.finish(Math.min(et().min - 570, FLOW_UNTIL)); fs.appendFileSync(path.join(DIR, "summaries", `${day}.md`), "\n" + md.replace(/^## /, "### ")); });
  await degenSafe(async () => { degen.finish(); const f = path.join(__dirname, "degen", "summaries", `${day}.md`); if (fs.existsSync(f)) fs.appendFileSync(path.join(DIR, "summaries", `${day}.md`), "\n" + fs.readFileSync(f, "utf8").replace(/^## /, "### ")); });

  // after 3:00 PM: no new marks; finish the open trade / watches on their contracts' bars
  function stepOnly(B) {
    const acts = [];
    for (const vm of ld.dayMarks) if (ld.live(vm)) ld.path(vm, optCache[vm.sym]);
    for (let T = ld.lastT + 1; T <= B - 1; T++) for (const a of core.step(T)) acts.push(a);
    ld.lastT = Math.max(ld.lastT, B - 1);
    return { fresh: [], acts };
  }

  async function flattenAll(why) {
    log("flatten", { why });
    if (!LIVE) { for (const p of core.open.slice()) { const c = lastClose(p.m.sym) || p.fillPx; core.pos = p; core.exit([], p.j ?? p.i, c / p.fillPx - 1, why); } core.sync(); return; }
    if (rest) { await broker.cancel(rest.id).catch(() => null); rest = null; }
    for (const p of core.open.slice()) if (!p.pending) { p.exiting = true; await liveExit(p, why).catch((e) => log("sell_failed", { err: String(e.message).slice(0, 200) })); }
    let n = 0;
    if (BROKER === "public") { for (const o of (await broker.openOptionOrders().catch(() => [])).filter(ownOrd)) { await broker.cancel(o.orderId || o.id).catch(() => null); n++; } } // only this bot's underlying (two bots share the account)
    else n = await broker.cancelAllOpen().catch(() => 0);
    if (n) log("cancelled_open_orders", { count: n });
    for (const p of (await broker.openOptionPositions()).filter(ownPos)) { // anything Robinhood still shows: sell at the bid
      const q = Math.round(+p.quantity);
      const b = await broker.optionBid(p.option_id).catch(() => null);
      const id = await broker.placeById({ option_id: p.option_id, side: "sell", qty: q, limit: Math.max(0.01, (b && b.bid) || 0.01) });
      log("flatten_sell", { option_id: p.option_id, qty: q, limit: b && b.bid, id });
    }
    for (const p of core.open.slice()) {
      if (p.pending) core.entryFailed(why, p); // the entry never went through
      else { core.open = core.open.filter((o) => o !== p); core.sync(); log("position_dropped", { sym: p.m.sym, note: "sold in the flatten; see the Robinhood account for the price" }); }
    }
    st.halt = st.halt || why;
  }
}

// ---------- files ----------
const READ_COLS = ["vixfix_reversal", "reversal", "ran_hard", "stalled", "fg80", "shade_ok", "spy_30m_your_way", "two_charts", "pane_with", "first_dots",
  "trend_your_way", "shade_your_way", "option_trend_your_way", "strong_trend", "shrinking", "busy", "x_printed", "first_of_kind", "dot_before", "near_extreme", "day_your_way", "big_move_day", "under_3"];
const RAW_COLS = ["mv15", "ne5", "st", "vk", "mv30", "eg"];
const EXTRA_COLS = ["spy_bg", "call_bg", "put_bg", "spy_trend", "spy_over_tl", "option_over_tl", "spy_vf_fear", "spy_vf_greed", "call_vf_fear", "call_vf_greed", "put_vf_fear", "put_vf_greed",
  "spy_cvf_fear", "spy_cvf_greed", "call_cvf_fear", "call_cvf_greed", "put_cvf_fear", "put_cvf_greed", "ttm_squeeze", "ttm_mom",
  "gex_net", "gex_zero", "gex_call_wall", "gex_put_wall", "to_zero_gamma", "to_call_wall", "to_put_wall",
  "flow_call_vol5", "flow_put_vol5", "flow_call_vol15", "flow_put_vol15", "flow_call_prem5", "flow_put_prem5", "flow_call_prem15", "flow_put_prem15", "vix", "vix1d"];
const CH_KEYS = ["age_s", "regime", "net_gex_vol_m", "net_gex_oi_m", "net_gex_chg5_m", "flip", "ceiling", "floor", "to_ceiling", "to_floor", "room", "exp_move", "max_pain", "skew_pane", "skew_chg5", "skew_chg15", "skew_25d", "iv", "iv_chg5", "delta", "gamma", "theta", "vega", "bias_bull", "bias_bear", "bias_signs", "vwap", "magnet", "to_magnet"];
const CH_COLS = CH_KEYS.map((k) => "ch_" + k); // chain recorder (Dec 18), added at the end so older rows just leave them blank
const MARK_COLS = ["day", "time", "kind", "chart", "side", "mark_price", "contract", "matched", "taken", "skip", ...READ_COLS, ...RAW_COLS, ...EXTRA_COLS, "fill", "exit", "result_pct", "minutes_held", "exit_reason", "spread_entry", "spread_exit", "seen_late_min", "opt_atr_pct", "opt_ema9_dist_pct", "opt_ema9_slope_pct", "und_atr_vs_day", "vix_wvf", "vix_chg15", "vix1d_wvf", ...CH_COLS];
const csvq = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
function flat(r) {
  const x = r.extras || {}, rv = (r.raw && r.raw.rv) || {}, c = (k) => x[k] || {}, f = x.flow || {}, g = x.gex || {};
  return {
    ...r, ...(r.readings || {}), mv15: rv.mv15, ne5: rv.ne5, st: rv.st, vk: rv.vk, mv30: r.raw && r.raw.mv30, eg: r.raw && r.raw.eg,
    spy_bg: c("spy").bg, call_bg: c("call").bg, put_bg: c("put").bg, spy_trend: c("spy").trend, spy_over_tl: c("spy").over_trend_line, option_over_tl: x.option_over_trend_line,
    spy_vf_fear: c("spy").vf_fear, spy_vf_greed: c("spy").vf_greed, call_vf_fear: c("call").vf_fear, call_vf_greed: c("call").vf_greed, put_vf_fear: c("put").vf_fear, put_vf_greed: c("put").vf_greed,
    spy_cvf_fear: (c("spy").cvf || {}).fear, spy_cvf_greed: (c("spy").cvf || {}).greed, call_cvf_fear: (c("call").cvf || {}).fear, call_cvf_greed: (c("call").cvf || {}).greed,
    put_cvf_fear: (c("put").cvf || {}).fear, put_cvf_greed: (c("put").cvf || {}).greed, ttm_squeeze: c("spy").ttm_squeeze, ttm_mom: c("spy").ttm_mom,
    gex_net: g.net_gamma, gex_zero: g.zero_gamma, gex_call_wall: g.call_wall, gex_put_wall: g.put_wall, to_zero_gamma: g.to_zero_gamma, to_call_wall: g.to_call_wall, to_put_wall: g.to_put_wall,
    flow_call_vol5: (f.call || {}).v5, flow_put_vol5: (f.put || {}).v5, flow_call_vol15: (f.call || {}).v15, flow_put_vol15: (f.put || {}).v15,
    flow_call_prem5: (f.call || {}).p5, flow_put_prem5: (f.put || {}).p5, flow_call_prem15: (f.call || {}).p15, flow_put_prem15: (f.put || {}).p15, vix: x.vix, vix1d: x.vix1d,
    mark_price: r.vm ? r.vm.e : r.mark_price, under_3: r.vm && r.vm.e != null ? (r.vm.e < 3 ? 1 : 0) : "",
    spread_entry: r.spread_entry, spread_exit: r.trade ? r.trade.spreadOut : r.spread_exit,
    opt_atr_pct: (x.tech || {}).opt_atr_pct, opt_ema9_dist_pct: (x.tech || {}).opt_ema9_dist_pct, opt_ema9_slope_pct: (x.tech || {}).opt_ema9_slope_pct,
    und_atr_vs_day: (x.tech || {}).und_atr_vs_day, vix_wvf: x.vix_wvf, vix_chg15: x.vix_chg15, vix1d_wvf: x.vix1d_wvf,
    ...Object.fromEntries(CH_KEYS.map((k) => ["ch_" + k, (x.chain || {})[k]])),
  };
}
function writeMarksLog(rows) {
  const F = path.join(DIR, "marks_log.csv");
  if (fs.existsSync(F)) { // a column was added at the end (seen_late_min, Dec 2): extend the header; older rows just leave it blank
    const txt = fs.readFileSync(F, "utf8"), nl = txt.indexOf("\n"), h = nl < 0 ? txt : txt.slice(0, nl), want = MARK_COLS.join(",");
    if (h !== want && want.startsWith(h + ",")) fs.writeFileSync(F, want + (nl < 0 ? "\n" : txt.slice(nl)));
  }
  const head = !fs.existsSync(F) ? MARK_COLS.join(",") + "\n" : "";
  fs.appendFileSync(F, head + rows.map((r) => { const o = flat(r); return MARK_COLS.map((k) => csvq(o[k])).join(","); }).join("\n") + (rows.length ? "\n" : ""));
}
function writeRatchetLog(day, shadows, st) {
  if (!shadows.length) return;
  try { // one row per trade per minute: how the bid really moved, so exits (5%/10% splits, runners, early cuts) can be replayed on real bids
    const BF = path.join(DIR, "bidpath_log.csv"), BH = ["day", "time", "setup", "sym", "fill", "minute", "bid_lo", "bid_hi", "ask_hi", "pct_lo", "pct_hi", "polls"];
    const br = [];
    for (const x of shadows) if (x.path) for (const [m, v] of [...x.path.entries()].sort((a, b) => a[0] - b[0])) br.push([day, x.t, x.setup, x.sym, x.fill, m, v.bidLo, v.bidHi, v.askHi, +((v.bidLo / x.fill - 1) * 100).toFixed(1), +((v.bidHi / x.fill - 1) * 100).toFixed(1), v.n].join(","));
    if (br.length) fs.appendFileSync(BF, (fs.existsSync(BF) ? "" : BH.join(",") + "\n") + br.join("\n") + "\n");
  } catch (e) { /* log-only: never let this touch the run */ }
  const F = path.join(DIR, "ratchet_log.csv"), H = ["day", "time", "setup", "sym", "fill", "real_pct", "shadow_pct", "armed", "best_seen_pct", "why", "minutes", "trail_pct", "trail_why", "red_pct", "red_why", "tp10_pct", "tp10_why"];
  if (fs.existsSync(F)) { // columns added at the end (weakness exits, Dec 3): extend the header; older rows leave them blank
    const txt = fs.readFileSync(F, "utf8"), nl = txt.indexOf("\n"), h = nl < 0 ? txt : txt.slice(0, nl), want = H.join(",");
    if (h !== want && want.startsWith(h + ",")) fs.writeFileSync(F, want + (nl < 0 ? "\n" : txt.slice(nl)));
  }
  const real = (x) => { const t = st.trades.find((r) => r.day === day && r.t === x.t && r.setup === x.setup); return t ? t.ret : ""; };
  fs.appendFileSync(F, (fs.existsSync(F) ? "" : H.join(",") + "\n") + shadows.map((x) => [day, x.t, x.setup, x.sym, x.fill, real(x), x.pct, x.armed ? 1 : 0, +x.best.toFixed(1), x.why, x.mins ?? "", ...(x.extra ? [x.extra.trail.pct, x.extra.trail.why, x.extra.red.pct, x.extra.red.why] : ["", "", "", ""]), ...(x.tp ? [x.tp.pct, x.tp.why] : ["", ""])].join(",")).join("\n") + "\n");
}
function writeTrades(st) {
  const H = ["day", "time", "setup", "sym", "qty", "limit", "fill", "exit", "result_pct", "minutes_held", "exit_reason", "pnl", "balance", "live", "spread_entry", "spread_exit"];
  fs.writeFileSync(path.join(DIR, "trades.csv"), H.join(",") + "\n" + st.trades.map((t) => [t.day, t.t, t.setup, t.sym, t.q, t.limit, t.fill, r2(t.fill * (1 + t.v)), t.ret, t.mins, t.why, t.pnl, t.eq, t.live ? "yes" : "no", t.spreadIn, t.spreadOut].map(csvq).join(",")).join("\n") + "\n");
}
function writeSummary({ day, live, st, events, rows, error, sawToday = true }) {
  const dir = path.join(DIR, "summaries");
  fs.mkdirSync(dir, { recursive: true });
  const T = st.trades.filter((t) => t.day === day), pnl = T.reduce((a, t) => a + t.pnl, 0), won = T.filter((t) => t.v > 0).length;
  const L = [`## Vibe trader${SYM !== "SPY" ? " " + SYM : ""} · ${day} · ${live ? `LIVE (${BROKER === "public" ? "Public" : "Robinhood"})` : "DRY RUN (no orders sent)"}`, ""];
  if (!sawToday) L.push("No SPY bars today (market closed?).");
  L.push(`**Day:** ${usd(st.dayStart || st.balance)} → ${usd(st.balance)} (${pnl >= 0 ? "+" : ""}${usd(pnl)}) · ${T.length} trade${T.length === 1 ? "" : "s"}, ${won} won · ${rows.length} marks logged`);
  for (const t of T) L.push(`- ${t.t} **${t.setup}** ${t.sym} x${t.q} @ ${t.fill} → **${t.ret >= 0 ? "+" : ""}${t.ret}%** (${t.pnl >= 0 ? "+" : ""}${usd(t.pnl)}) · ${t.why} · ${t.mins} min`);
  const matched = rows.filter((r) => r.matched && !r.taken);
  if (matched.length) L.push("", "**Setups that matched but weren't taken:** " + matched.map((r) => `${r.time} ${r.matched} (${r.skip.replace(/^no setup.*?·\s*/, "")})`).join(" · "));
  L.push("", `Every mark, taken or skipped, is in spy0dte/vibe/marks_log.csv.`);
  if (st.halt) L.push("", `**Stopped today:** ${st.halt}`);
  if (error) L.push("", "**Error:** `" + String(error).slice(0, 300).replace(/`/g, "'") + "`");
  const all = st.trades, aw = all.filter((t) => t.v > 0).length;
  L.push("", `**All trades:** ${all.length}, ${aw} won · balance ${usd(st.balance)} · rules in spy0dte/vibe/rulebook.json`);
  fs.writeFileSync(path.join(dir, `${day}.md`), L.join("\n") + "\n");
  fs.writeFileSync(path.join(dir, `${day}.title`), `${live ? "LIVE" : "dry run"} · ${T.length} trade${T.length === 1 ? "" : "s"} · ${pnl >= 0 ? "+" : ""}${usd(pnl)}`);
  void events;
}

module.exports = { main };
if (require.main === module || process.env.VIBE_RUN === "1") main().catch((e) => { console.error(e); process.exit(1); });
