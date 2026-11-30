// SPY 0DTE live bot (Robinhood MCP account): FADE MAIN + TREND YOUR WAY + SWING BREAK. Rules approved by the user on Nov 29, 2026
// ("Let it run", then "max safest" compounding, then "All 3"). Full rules: spy0dte/FADE.md. The Fade part below:
//   Fade MAIN only, copied from the Edge Stress Test (track.js / bs_build.js "fadeA"), detected with shadow.js (same code as the shadow log):
//   10:01 AM - 1:45 PM ET · SPY 0DTE · a pane arrow (SPY / call-chart / put-chart) AGAINST the trend line · SPY ran $1.50+ against in 15 min ·
//   no new day extreme in 5 min · last 3 bodies < 0.8x the 10 before · SPY's side 90+ in 10 min with the other side 20 or under ·
//   the 1-ITM contract's fear 90+ in 10 min with its greed 20 or under · SPY your way on the day 0.3%+.
//   Contract: 1 strike in the money. Entry: limit 5% under the quote, cancelled after 5 min. Exit, whole ratchet: -75% stop until +20%;
//   at +20% the stop jumps to +15%, then steps up 5% behind each new 5% high; out at 30 min if it never reaches +20%; 120 min max.
//   TREND YOUR WAY (track.js "Option 2"): white dot or pane arrow, trend line your way, shading not against, 9:45-12:59; STRONG TREND ONLY
//   (Nov 29: SPY moved $0.30+ your way in 30 min and EMA13 is $0.10+ past EMA34), 1 ITM; half at +10% then breakeven, runner out at minute 15, -75% stop, white dot x = out at minute 10.
//   SWING BREAK (swing.js): SPY fear (calls) / greed (puts) 95+ with the other 25 or under, first minute both break, SPY ran $1.00-3.50 against,
//   12:00-2:59; 1 ITM; -50% stop until +10%, then ratchet (+5%, 5% behind each 5% high), out at 30 min if no +10%.
//   Trend and Swing: skipped if any chart (SPY / call / put) has the user's Clean VF running against the trade at the signal.
//   Size: 50% of the account per trade (weak-trend 25%), whole contracts, at least 1 if it costs 50% or less. One trade at a time, first come.
//   Safety: any loss worse than -50%, or 2 losses in a row -> stop trading live, back to DRY RUN (state.liveOff) until you clear it.
//   Everything closed by 3:08 PM; the 3:20-3:45 safety close also closes anything left in the Robinhood account.
// LIVE only when FADE_LIVE is "yes" AND state.liveOff is not set. Prices from Public, orders to Robinhood. Files: spy0dte/fade/.
const fs = require("fs");
const path = require("path");
const { PublicAPI, sleep } = require("./public");
const { closedOnly, paneStrikes, osi, coreT } = require("./marks");
const { Engine } = require("./engine");
const { freshState, newDay } = require("./ledger");
const S = require("./shadow");

const DIR = path.join(__dirname, "fade");
fs.mkdirSync(DIR, { recursive: true });
const STATE = path.join(DIR, "state.json");
const MODE = process.env.MODE || "run"; // run | check
const HALF_DAYS = { "2026-12-24": true, "2027-11-26": true, "2027-12-24": true };
const r2 = (x) => Math.round(x * 100) / 100;
const usd = (x) => (x < 0 ? "-$" : "$") + Math.abs(Math.round(x)).toLocaleString("en-US");

const FADE_CFG = {
  // signal windows, minutes after 9:30 (from <= tod < to)
  win: { fade: [31, 255], trend: [15, 210], swing: [150, 330] },
  order: ["fade", "swing", "trend"], // same-minute tie: cleanest first
  pct: 0.5, weakPct: 0.25, minOneUpTo: 0.5,
  stop: { fade: 0.75, swing: 0.5, trend: 0.75 }, arm: { fade: 0.2, swing: 0.1 }, stepPct: 0.05, noArmOutMin: 30, maxHold: 120,
  liveOffLoss: -0.50, liveOffStreak: 2,
  // engine settings used as they are: entryDisc 5% (rounded down), cancelMin 5, minPrice $0.80, maxSpread 10%, flattenAtTod 3:08 PM
};

function et(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  const day = `${p.year}-${p.month}-${p.day}`;
  const asUTC = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return { day, min: +p.hour * 60 + +p.minute, sec: +p.second, hms: `${p.hour}:${p.minute}:${p.second}`, offSec: Math.round((asUTC - d.getTime()) / 1000) };
}
function loadState() { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return freshState(); } }
function saveState(st) { fs.writeFileSync(STATE, JSON.stringify(st, null, 1)); }

// The 1-ITM contract for a fade signal at SPY price px (same as shadow.js / itm.js: first out-of-the-money strike, 2 strikes in)
function itmN(day, side, px, steps) {
  const Lg = side === "C";
  const K0 = Lg ? Math.floor(px) + 1 : Number.isInteger(px) ? px - 1 : Math.floor(px);
  return osi(day, side, Lg ? K0 - steps : K0 + steps);
}
const itm1 = (day, side, px) => itmN(day, side, px, 2);

class FadeEngine extends Engine {
  // tpPut null: Trend sells half at +10% on puts too (the tracker's Option 2); trend windows start 9:45: Robinhood refuses option stops before then
  constructor(o) { super({ ...o, cfg: { ...(o.cfg || {}), stopPct: 0.75, maxHold: FADE_CFG.maxHold, trendSizing: false, tpPut: null, tp: 0.10, runnerMin: 15, xMin: 10 } }); this.fc = { ...FADE_CFG, ...(o.fade || {}) }; }

  markSkip(m) {
    if (this.halted()) return "stopped: " + this.st.halt;
    if (this.pos || this.pending || (this.lastExitBarT != null && m.ts <= this.lastExitBarT)) return "in a trade (one at a time)";
    const w = this.fc.win[m.setup];
    if (!w) return "unknown setup";
    if (m.tod < w[0] || m.tod >= w[1]) return `outside the ${m.setup} window`;
    return null;
  }

  // the engine's entry, with the Fade size rule
  async tryEntry(m) {
    const c = this.cfg, f = this.fc, sym = m.contract.sym;
    const q = await this.mk.quote(sym, m);
    if (!q) return this.log("mark_skip", { mark: m.brief, sym, why: "no quote" });
    const why = q.stale ? `stale quote (${q.ageSec}s old)` : !(q.bid > 0 && q.ask > 0) ? "no bid/ask"
      : q.ref < c.minPrice ? `under $${c.minPrice.toFixed(2)} ($${q.ref.toFixed(2)})`
      : q.spreadPct > c.maxSpread ? `spread ${(q.spreadPct * 100).toFixed(1)}% > ${c.maxSpread * 100}%` : null;
    if (why) return this.log("mark_skip", { mark: m.brief, sym, why, quote: q });
    const limit = Math.floor(q.ref * (1 - c.entryDisc) * 100 + 1e-9) / 100;
    const bp = this.live ? await this.br.optionsBuyingPower() : null;
    const money = this.live ? Math.min(bp, this.st.balance) : this.st.balance;
    const pct = m.setup === "trend" && m.weak ? f.weakPct : f.pct;
    let qty = Math.floor((money * pct) / (limit * 100));
    if (qty < 1 && limit * 100 <= money * f.minOneUpTo) qty = 1; // at least 1 contract if it costs 50% or less of the account
    if (limit * 100 * qty > money) qty = Math.floor(money / (limit * 100)); // never more than the account holds
    if (!(qty >= 1)) return this.log("mark_skip", { mark: m.brief, sym, why: `can't afford 1 contract (money $${money.toFixed(0)}, limit $${limit.toFixed(2)})` });
    const order = { symbol: sym, side: "BUY", type: "LIMIT", qty, limit, openClose: "OPEN" };
    let id = "dry-" + m.ts + "-" + m.setup;
    if (this.live) id = await this.br.place(order);
    this.pending = { m, sym, qty, limit, fillAt: limit, id, markT: m.ts, placedC: this.mk.nowC() };
    this.log(this.live ? "order_buy" : "order_buy_DRY", { setup: m.setup, mark: m.brief, sym, qty, limit, ref: q.ref, bid: q.bid, ask: q.ask, money: Math.round(money), pct });
  }

  async openPosition(p, qty, price, fillBarT) {
    this.cfg.stopPct = this.fc.stop[p.m.setup] || 0.75; // -75% (fade, trend) or -50% (swing)
    return super.openPosition(p, qty, price, fillBarT);
  }

  // whole ratchet (est_page.js ratchetExit): stop -75% until +20%; then max(0, floor(peak to 5%) - 5%), so +15% at +20%; out at 30 min if never +20%
  async step(i, o) {
    const pos = this.pos, f = this.fc, E = pos.entry, setup = pos.m.setup;
    if (setup === "trend") return super.step(i, o); // the engine's own Option 2 exits (half +10%, breakeven, runner 15 min, x at 10)
    const arm = f.arm[setup];
    if (!this.live && o.lo <= pos.stop + 1e-9) return this.closed(pos.left, pos.stop, pos.armed ? "ratchet stop" : `stop -${Math.round(pos.stopPct * 100)}%`, !pos.armed);
    const hiR = o.hi / E - 1;
    if (!pos.armed && hiR >= arm - 1e-9) { pos.armed = true; this.log("ratchet_armed", { sym: pos.sym, price: r2(o.hi) }); }
    pos.peak = Math.max(pos.peak || 0, hiR);
    if (pos.armed) {
      const lvl = Math.max(0, Math.floor(pos.peak * 20 + 1e-9) / 20 - f.stepPct);
      const px = r2(E * (1 + lvl));
      if (px > pos.stop + 0.005) await this.placeStop(px, pos.left);
      if (!this.pos) return;
      if (this.live && o.bid <= pos.stop) return this.sellAll(o, "ratchet stop (bid under the stop)"); // backup if the broker stop lags
    } else if (i >= f.noArmOutMin) return this.sellAll(o, `30 min, never reached +${Math.round(arm * 100)}%`);
    if (i >= this.cfg.maxHold) return this.sellAll(o, "max hold 120 min");
  }

  // the broker stop that fills after +20% is the ratchet, not the -75% stop
  async closed(qty, px, why, hitStop = false) {
    if (this.pos && this.pos.armed && this.pos.m.setup !== "trend" && /^(stop|breakeven)/.test(why)) why = "ratchet stop";
    return super.closed(qty, px, why, hitStop && !(this.pos && this.pos.armed));
  }

  afterTrade(pos) {
    const st = this.st, f = this.fc, t = st.trades[st.trades.length - 1];
    if (pos && pos.m) t.setup = pos.m.setup;
    st.lossRun = t.ret < 0 ? (st.lossRun || 0) + 1 : 0;
    let off = null;
    if (t.ret / 100 <= f.liveOffLoss) off = `a loss worse than ${Math.round(f.liveOffLoss * 100)}% (${t.ret}%)`;
    else if (st.lossRun >= f.liveOffStreak) off = `${st.lossRun} losses in a row`;
    if (off) {
      st.halt = off;
      if (this.live) st.liveOff = `${st.day}: ${off}`;
      this.log("shutoff", { why: off, live: this.live ? "LIVE trading switched OFF: dry run from now until you clear it" : "dry run" });
    }
  }
}

async function main() {
  const T0 = et(), day = T0.day;
  const logDir = path.join(DIR, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, `${day}.jsonl`);
  const events = [];
  const log = (event, data = {}) => {
    const row = { at: et().hms, event, ...data };
    events.push(row);
    fs.appendFileSync(logFile, JSON.stringify(row) + "\n");
    console.log(`${row.at} ${event} ${JSON.stringify(data)}`);
  };

  const st = loadState();
  if (process.env.CLEAR_LIVEOFF === "yes" && st.liveOff) { log("liveoff_cleared_by_you", { was: st.liveOff }); st.liveOff = null; st.lossRun = 0; saveState(st); }
  if (MODE === "run" && st.lastRunDay === day && process.env.RESTART !== "yes") { console.log(`Already ran today (${day}); exiting.`); return; }
  if (MODE === "run" && !process.env.FORCE && (T0.min < 9 * 60 || T0.min > 11 * 60)) { console.log(`Not the 9:20 ET start (it is ${T0.hms} ET); exiting.`); return; }
  const LIVE = process.env.FADE_LIVE === "yes" && !st.liveOff;

  const api = new PublicAPI(process.env.PUBLIC_API_SECRET, { accountId: process.env.PUBLIC_ACCOUNT_ID || "" });
  await api.auth();
  let broker = null;
  if (LIVE || MODE === "check") {
    const { RobinhoodBroker } = require("./rh");
    broker = new RobinhoodBroker({ accountNumber: process.env.RH_ACCOUNT || "", log });
    const info = await broker.setup();
    log("robinhood", { account: "…" + info.account.slice(-4), type: info.type, optionLevel: info.optionLevel });
  }
  log("start", { strategy: "Fade MAIN + Trend your way + Swing Break", mode: LIVE ? "LIVE (Robinhood)" : "DRY RUN (no orders)", why: !LIVE && st.liveOff ? "live switched off: " + st.liveOff : undefined, balance: st.balance });

  if (MODE === "check") {
    const bp = await broker.optionsBuyingPower();
    const pos = await broker.openOptionPositions(), ord = await broker.openOptionOrders();
    log("check_robinhood", { buyingPower: bp, openPositions: pos.length, openOrders: ord.length });
    const spy = await api.bars("SPY", "EQUITY");
    log("check_spy_bars", { count: spy.length, last: spy.length ? spy[spy.length - 1].timestamp : null });
    if (spy.length) { const px = +spy[spy.length - 1].close, sym = itm1(spy[spy.length - 1].timestamp.slice(0, 10), "C", px);
      log("check_contract", { sym, q: (await api.quotes([sym], "OPTION"))[sym] || null, option_id: await broker.optionId(sym).catch((e) => "not found: " + String(e.message).slice(0, 80)) }); }
    return;
  }

  if (process.env.RESTART === "yes") {
    if (LIVE) { const pos = await broker.openOptionPositions(), ord = await broker.openOptionOrders(); if (pos.length || ord.length) { log("restart_refused", { openPositions: pos.length, openOrders: ord.length }); return; } }
    st.halt = null; st.day = null; log("restart_by_you", {});
  }
  newDay(st, day);
  if (LIVE) {
    const pos = await broker.openOptionPositions(), ord = await broker.openOptionOrders();
    if (pos.length || ord.length) { log("start_refused", { openPositions: pos.length, openOrders: ord.length, note: "something is already open in the Robinhood account: close it first" }); saveState(st); writeSummary({ day, live: LIVE, st, events, error: "something was already open in the Robinhood account" }); return; }
    st.balance = r2(await broker.optionsBuyingPower()); st.dayStart = st.balance;
    log("buying_power", { robinhood: st.balance });
  }
  st.lastRunDay = day;
  saveState(st);
  const half = !!HALF_DAYS[day];

  const optCache = {};
  const market = {
    nowC: () => Math.floor(Date.now() / 1000) + et().offSec,
    async quote(sym) {
      const q = (await api.quotes([sym], "OPTION"))[sym];
      if (!q || q.outcome !== "SUCCESS") return null;
      const bid = +q.bid || 0, ask = +q.ask || 0, mid = bid > 0 && ask > 0 ? (bid + ask) / 2 : +q.last || 0;
      const ts = [q.bidTimestamp, q.askTimestamp].filter(Boolean).map(Date.parse);
      const ageSec = ts.length ? Math.round((Date.now() - Math.max(...ts)) / 1000) : null;
      return { bid, ask, ref: mid, last: +q.last || 0, spreadPct: mid > 0 ? (ask - bid) / mid : 9, ageSec, stale: ageSec == null || ageSec > 30 };
    },
    optBars: (sym) => optCache[sym] || [],
  };
  const saved = {}; // Public bars: SPY + today's 0DTE contracts the fade read needs
  const fetchOpt = async (sym, nowReal) => { const b = closedOnly(await api.bars(sym, "OPTION"), nowReal); saved[sym] = b; optCache[sym] = b.map((x) => ({ t: coreT(x), o: +x.open, h: +x.high, l: +x.low, c: +x.close })); };

  const eng = new FadeEngine({ state: st, market, broker: LIVE ? broker : null, log, cfg: half ? { flattenAtTod: 200 } : {} });
  const endMin = half ? 13 * 60 : 15 * 60 + 10;
  let lastBarT = 0, sawToday = false, error = null, signals = 0;
  while (et().min < 9 * 60 + 25) await sleep(5000);
  log("watching", { window: "10:01 AM - 1:44 PM signals", until: half ? "1:00 PM" : "3:10 PM" });

  while (et().min < endMin) {
    try {
      const nowReal = Math.floor(Date.now() / 1000), t = et();
      if (t.min >= 9 * 60 + 31 && t.sec >= 3 && Math.floor(nowReal / 60) * 60 - 60 > lastBarT) {
        const spy = closedOnly(await api.bars("SPY", "EQUITY"), nowReal).filter((b) => b.timestamp.slice(0, 10) === day);
        if (!spy.length && t.min >= 9 * 60 + 45) { log("market_closed", { note: "no SPY bars for today" }); break; }
        const last = spy[spy.length - 1];
        if (last && Math.floor(Date.parse(last.timestamp) / 1000) > lastBarT) {
          sawToday = true;
          lastBarT = Math.floor(Date.parse(last.timestamp) / 1000);
          saved.SPY = spy;
          for (const s of [eng.pending && eng.pending.sym, eng.pos && eng.pos.sym].filter(Boolean)) await fetchOpt(s, nowReal);
          await eng.tick();
          const hm = last.timestamp.slice(11, 16).split(":").map(Number), px = +last.close, tod = hm[0] * 60 + hm[1] - 570; // minutes after 9:30
          if (!eng.pos && !eng.pending && !st.halt && tod >= 10 && tod < 330) { // signals checked 9:40-3:00; each setup has its own window
            // the charts the fade read uses: the first out-of-the-money call/put (pane arrows) and the 1-ITM call/put (contract fear/greed)
            const ks = paneStrikes(px);
            for (const s of [osi(day, "C", ks.call), osi(day, "P", ks.put), itm1(day, "C", px), itm1(day, "P", px)]) await fetchOpt(s, nowReal);
            let r = S.analyze(S.fromSaved(day, day, saved), {});
            const more = r.needs.filter((s) => s.slice(3, 9) === day.slice(2).replace(/-/g, "") && !saved[s]).slice(0, 2);
            if (more.length) { for (const s of more) await fetchOpt(s, nowReal); r = S.analyze(S.fromSaved(day, day, saved), {}); }
            eng.kills = r.kills || []; // x marks, for the white-dot x exit on Trend trades
            const fresh = r.rows.filter((x) => FADE_CFG.order.includes(x.avenue) && x._m.tod === tod)
              .sort((a, b) => FADE_CFG.order.indexOf(a.avenue) - FADE_CFG.order.indexOf(b.avenue));
            for (const x of fresh) {
              signals++;
              const setup = x.avenue, steps = x._s.steps || 2;
              const m = { ...x._m, k: x._m.k, setup, weak: setup === "trend" && steps === 4, t: x.time, s: x.side, side: x.side === "C" ? "long" : "short", tod, contract: { sym: itmN(day, x.side, x._m.px, steps) } };
              m.brief = { setup, t: x.time, s: x.side, src: x._m.src || x._m.k, px: m.px, flag: x.flag, cleanVF_against: x.cvf_against, spy: [x.spy_fear, x.spy_greed] };
              log("signal", { ...m.brief, contract: m.contract.sym });
              if (setup === "trend" && steps === 4) { log("mark_skip", { mark: m.brief, why: "weak trend (strong-trend Trend only, Nov 29)" }); continue; }
              if (setup !== "fade" && x.cvf_against !== "no") { log("mark_skip", { mark: m.brief, why: x.cvf_against === "yes" ? "Clean VF: a chart is running against it" : "Clean VF reading missing" }); continue; }
              await eng.onMarks([m], eng.kills);
              if (eng.pending) break;
            }
          }
          saveState(st);
        }
      } else if (LIVE && (eng.pos || eng.pending)) {
        await eng.tick();
      }
    } catch (e) {
      error = String((e && e.stack) || e);
      log("ERROR", { err: error.slice(0, 600) });
      try { await eng.flatten("error: closing everything and stopping for the day", true); }
      catch (e2) { log("FLATTEN_FAILED", { err: String(e2.message || e2).slice(0, 400), note: "CHECK YOUR ROBINHOOD ACCOUNT" }); }
      st.halt = st.halt || "error";
      break;
    }
    if (st.halt && !eng.pos && !eng.pending) { log("done_for_day", { why: st.halt }); break; }
    await sleep(LIVE && eng.pos ? 1500 : LIVE && eng.pending ? 3000 : 5000);
  }
  if (eng.pos || eng.pending) { try { await eng.flatten("end of the run"); } catch (e) { log("FLATTEN_FAILED", { err: String(e.message || e), note: "CHECK YOUR ROBINHOOD ACCOUNT" }); } }
  saveState(st);
  writeCsv(st);
  writeSummary({ day, live: LIVE, st, events, error, sawToday, signals });
}

function writeCsv(st) {
  const H = ["day", "time", "setup", "side", "sym", "qty", "entry", "ret", "pnl", "balance", "exits", "live"];
  const q = (v) => { const s = v == null ? "" : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  fs.writeFileSync(path.join(DIR, "trades.csv"), H.join(",") + "\n" + st.trades.map((t) => [t.day, t.mark && t.mark.t, t.setup || "", t.mark && t.mark.s, t.sym, t.qty, t.entry, t.ret, t.pnl, t.balance, t.exits, t.dry ? "no" : "yes"].map(q).join(",")).join("\n") + "\n");
}

function writeSummary({ day, live, st, events, error, sawToday, signals = 0 }) {
  const dir = path.join(DIR, "summaries");
  fs.mkdirSync(dir, { recursive: true });
  const T = st.trades.filter((t) => t.day === day), pnl = T.reduce((a, t) => a + t.pnl, 0);
  const all = st.trades, won = all.filter((t) => t.ret > 0).length;
  const L = [`## Live bot (Fade · Trend · Swing) · ${day} · ${live ? "LIVE (Robinhood)" : "DRY RUN (no orders sent)"}`, ""];
  if (!sawToday) L.push("No SPY bars today (market closed?).");
  L.push(`**Day:** ${usd(st.dayStart || st.balance)} → ${usd(st.balance)} (${pnl >= 0 ? "+" : ""}${usd(pnl)}) · ${T.length} trade${T.length === 1 ? "" : "s"} · ${signals} signal${signals === 1 ? "" : "s"}`);
  for (const t of T) L.push(`- ${t.mark.t} ${t.setup || ""} ${t.mark.s === "C" ? "call" : "put"} ${t.sym} x${t.qty} @ ${t.entry} → **${t.ret >= 0 ? "+" : ""}${t.ret}%** (${t.pnl >= 0 ? "+" : ""}${usd(t.pnl)}) · ${t.exits}`);
  const skips = events.filter((e) => e.event === "mark_skip" || e.event === "entry_cancel");
  if (skips.length) L.push("", "**Signals not taken:** " + skips.map((e) => `${(e.mark && e.mark.t) || ""} ${e.why}`).join(" · "));
  if (st.halt) L.push("", `**Stopped today:** ${st.halt}`);
  if (st.liveOff) L.push("", `⚠️ **Live trading is OFF:** ${st.liveOff}. The bot runs as a dry run until you clear it (run the workflow with clear_liveoff = yes).`);
  if (error) L.push("", "**Error:** `" + String(error).slice(0, 300).replace(/`/g, "'") + "`");
  L.push("", `**All trades:** ${all.length}, ${won} won · balance ${usd(st.balance)} · rules in spy0dte/FADE.md`);
  fs.writeFileSync(path.join(dir, `${day}.md`), L.join("\n") + "\n");
  fs.writeFileSync(path.join(dir, `${day}.title`), `${live ? "LIVE" : "dry run"} · ${T.length} trade${T.length === 1 ? "" : "s"} · ${pnl >= 0 ? "+" : ""}${usd(pnl)}`);
}

module.exports = { FadeEngine, FADE_CFG, itm1, itmN };
if (require.main === module || process.env.FADE_RUN === "1") main().catch((e) => { console.error(e); process.exit(1); });
