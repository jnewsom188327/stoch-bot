// DEGEN DRY RUN (Dec 3, user: "Yes please"): the Edge Stress Test's "Best every mark" style, paper only, inside the SPY vibe bot.
// It never places an order. Its job is to measure what the backtest can't: does the 5%-under bid really fill, and do the small wins survive real bids?
//
// Style: every mark (arrow, white dot, pane arrow) with the Vix Fix reversal reading (vixfix_reversal = ran hard + stalled + candles
// shrinking + trend line against + fear/greed 80+), 10:01 AM to 3:00 PM · 1 strike in the money · bid 5% under the mark price for 5 min ·
// one trade at a time (a mark that prints while one is open is ignored) · no stop · scale in 2+2 · runner out at 15 min · out on x · breakeven.
//
// Exits, judged on the bids this bot polls (the stress test's tradeReturn, est_page.js, minute index -> minutes since the fill):
//   half the money goes in at the fill. In the first 15 min, if the ask drops to -10% (and no x has printed on a dot), the other half
//   goes in there. Once the bid is +1% over the first fill, that added half sells (and the breakeven stop is on). After that the rest
//   sells at minute 15 (runner) or at breakeven, whichever first. A white dot whose x printed within 10 min of it is sold at minute 10.
//   Otherwise it rides to 120 min (or 3:25 PM). Returns are on the full stake (an un-added half sits in cash), like the stress test.
// Two fills are logged: "ask" (the ask reached the bid price: a real fill) and "bar" (the contract traded a cent under it: what the
// stress test assumes). The paper account counts both; the summary shows how many were bar-only (would likely not have filled).
const fs = require("fs");
const path = require("path");
const { coreT } = require("../marks");

const DIR = __dirname;
const START = 1000;          // paper account start (Dec 3)
const BID_UNDER = 0.05, BID_MIN = 6, ADD_AT = 0.10, ADD_MIN = 15, BACK_AT = 0.01, X_MIN = 10, RUNNER_MIN = 15, HOLD_MIN = 120;
const FROM_TOD = 31, UNTIL_TOD = 330; // 10:01 AM (readings start) to 3:00 PM
const r2 = (x) => Math.round(x * 100) / 100, pct = (x) => +(x * 100).toFixed(1);

function itmSym(otm) { // OSI ...YYMMDD[C|P]KKKKKKKK: 2 strikes in from the bot's 1-out contract = 1 in the money
  const cp = otm[otm.length - 9], K = +otm.slice(-8) / 1000, K2 = cp === "C" ? K - 2 : K + 2;
  return otm.slice(0, -8) + String(Math.round(K2 * 1000)).padStart(8, "0");
}

class DegenShadow {
  constructor({ day, log, quote, bars, hardClose = 355 }) {
    this.day = day; this.log = log; this.quote = quote; this.bars = bars; this.hardClose = hardClose;
    this.stateFile = path.join(DIR, "state.json");
    try { this.st = JSON.parse(fs.readFileSync(this.stateFile, "utf8")); } catch { this.st = { balance: START, ask_balance: START, trades: [] }; }
    this.pos = null; this.today = []; this.signals = 0;
  }
  needSyms() { return this.pos ? [this.pos.sym] : []; }
  active() { return !!this.pos; }

  async onMark(vm) {
    if (!vm.readings || vm.readings.vixfix_reversal !== 1 || vm.tod < FROM_TOD || vm.tod > UNTIL_TOD) return;
    this.signals++;
    if (this.pos) { this.log("degen_skip", { t: vm.t, k: vm.k, s: vm.s, why: "a degen trade is open" }); return; }
    const sym = itmSym(vm.sym), q = await this.quote(sym).catch(() => null);
    if (!q || !(q.ref > 0)) { this.log("degen_skip", { t: vm.t, k: vm.k, s: vm.s, sym, why: "no quote for the 1-ITM contract" }); return; }
    const limit = Math.floor(q.ref * (1 - BID_UNDER) * 100 + 1e-6) / 100;
    this.pos = { state: "bid", vm, sym, e: r2(q.ref), limit, at: Date.now(), q0: q, minAsk: q.ask || null };
    this.log("degen_bid_DRY", { t: vm.t, k: vm.k, src: vm.src || undefined, s: vm.s, sym, mark: r2(q.ref), limit, quote: q });
  }

  // kills: today's x prints [{ts, side}] (marks.js); tod = minutes after 9:30 now
  async tick(tod, kills = []) {
    const p = this.pos; if (!p) return;
    const q = await this.quote(p.sym).catch(() => null);
    const mins = (Date.now() - (p.fillAt || p.at)) / 60000;
    if (p.state === "bid") {
      if (q && q.ask > 0) p.minAsk = p.minAsk == null ? q.ask : Math.min(p.minAsk, q.ask);
      const after = (this.bars(p.sym) || []).filter((b) => coreT(b) > p.vm.ts).slice(0, BID_MIN);
      const byAsk = q && q.ask > 0 && q.ask <= p.limit;
      const byBar = after.some((b) => +b.low <= p.limit - 0.01);
      if (byAsk || byBar) {
        Object.assign(p, { state: "held", fillAt: Date.now(), F: p.limit, by: byAsk ? "ask" : "bar", fillMin: +mins.toFixed(1), bank: 0, held: 0.5, add: 0, added: false, back: false, xChecked: false, best: 0, worst: 0 });
        this.log("degen_fill_DRY", { t: p.vm.t, sym: p.sym, price: p.F, by: p.by, after_min: p.fillMin, quote: q });
      } else if (mins >= BID_MIN) {
        this.log("degen_nofill", { t: p.vm.t, sym: p.sym, limit: p.limit, lowest_ask: p.minAsk, note: "5% under never reached in 6 min" });
        this.today.push({ t: p.vm.t, k: p.vm.k, s: p.vm.s, sym: p.sym, mark: p.e, limit: p.limit, by: "none", lowest_ask: p.minAsk });
        this.pos = null;
      }
      return;
    }
    if (!q || !(q.bid > 0)) { if (tod >= this.hardClose || mins >= HOLD_MIN) this.close(p.lastBid || p.F, tod >= this.hardClose ? "3:25 PM close" : "120 min", mins); return; }
    const F = p.F, g = q.bid / F - 1; p.lastBid = q.bid; p.best = Math.max(p.best, g); p.worst = Math.min(p.worst, g);
    if (p.back && q.bid <= F) return this.close(q.bid, "breakeven", mins);
    if (!p.added && mins <= ADD_MIN && !this.xSince(p, kills, Infinity) && q.ask > 0 && q.ask <= F * (1 - ADD_AT)) {
      p.added = true; p.add = 0.5; this.log("degen_add_DRY", { t: p.vm.t, sym: p.sym, price: r2(F * (1 - ADD_AT)), after_min: +mins.toFixed(1) });
    } else if (p.added && !p.back && q.bid >= F * (1 + BACK_AT)) {
      p.back = true; p.bank += 0.5 * (BACK_AT + ADD_AT); p.add = 0; this.log("degen_add_sold_DRY", { t: p.vm.t, sym: p.sym, price: r2(F * (1 + BACK_AT)), after_min: +mins.toFixed(1) });
    }
    if (!p.xChecked && mins >= X_MIN) { p.xChecked = true; if (this.xSince(p, kills, 600)) return this.close(q.bid, "x printed (out at 10 min)", mins); }
    if (p.back && mins >= RUNNER_MIN) return this.close(q.bid, "runner 15 min", mins);
    if (mins >= HOLD_MIN) return this.close(q.bid, "120 min", mins);
    if (tod >= this.hardClose) return this.close(q.bid, "3:25 PM close", mins);
  }
  xSince(p, kills, within) { // an x on the dot's side (the stress test only marks x's for white dots)
    if (p.vm.k !== "D") return false;
    const side = p.vm.s === "C" ? "long" : "short";
    return kills.some((k) => k.side === side && k.ts > p.vm.ts && k.ts - p.vm.ts <= within);
  }
  close(px, why, mins) {
    const p = this.pos, x = px / p.F - 1, r = p.bank + p.held * x + p.add * (x + ADD_AT);
    const n = Math.floor(this.st.balance / (p.F * 100)), pnl = r2(n * 100 * p.F * r);
    this.st.balance = r2(this.st.balance + pnl);
    if (p.by === "ask") { const na = Math.floor(this.st.ask_balance / (p.F * 100)); this.st.ask_balance = r2(this.st.ask_balance + na * 100 * p.F * r); }
    const tr = { day: this.day, t: p.vm.t, k: p.vm.k, src: p.vm.src || "", s: p.vm.s, sym: p.sym, mark: p.e, limit: p.limit, fill: p.F, by: p.by, fill_after_min: p.fillMin,
      added: p.added ? 1 : 0, add_sold: p.back ? 1 : 0, exit_bid: r2(px), result_pct: pct(r), best_pct: pct(p.best), worst_pct: pct(p.worst), minutes: Math.round(mins), why, contracts: n, pnl, balance: this.st.balance, ask_balance: this.st.ask_balance };
    this.st.trades.push(tr); this.today.push(tr); this.pos = null;
    this.log("degen_trade_DRY", tr);
    this.save();
  }
  finish(tod) { // bot stopping: close anything open at the last bid
    if (this.pos && this.pos.state === "held") this.close(this.pos.lastBid || this.pos.F, "bot stopped", (Date.now() - this.pos.fillAt) / 60000);
    else if (this.pos) { this.today.push({ t: this.pos.vm.t, k: this.pos.vm.k, s: this.pos.vm.s, sym: this.pos.sym, mark: this.pos.e, limit: this.pos.limit, by: "none", lowest_ask: this.pos.minAsk }); this.pos = null; }
    this.save(); this.write(); void tod;
  }
  save() { fs.writeFileSync(this.stateFile, JSON.stringify(this.st, null, 1)); }
  write() {
    const H = ["day", "t", "k", "src", "s", "sym", "mark", "limit", "fill", "by", "fill_after_min", "added", "add_sold", "exit_bid", "result_pct", "best_pct", "worst_pct", "minutes", "why", "contracts", "pnl", "balance", "ask_balance", "lowest_ask"];
    const F = path.join(DIR, "trades.csv");
    if (this.today.length) fs.appendFileSync(F, (fs.existsSync(F) ? "" : H.join(",") + "\n") + this.today.map((t) => H.map((k) => (t[k] ?? "")).join(",")).join("\n") + "\n");
    const T = this.today.filter((t) => t.by !== "none"), miss = this.today.filter((t) => t.by === "none"), all = this.st.trades;
    const L = [`## Degen dry run · ${this.day} (paper, no orders)`, "",
      `${this.signals} Vix Fix reversal signal${this.signals === 1 ? "" : "s"} · ${T.length} filled (${T.filter((t) => t.by === "ask").length} at the ask, ${T.filter((t) => t.by === "bar").length} only by a bar touching the price) · ${miss.length} never filled`];
    for (const t of this.today) L.push(t.by === "none" ? `- ${t.t} ${t.k} ${t.s} ${t.sym}: bid $${t.limit} (mark $${t.mark}) not filled, lowest ask $${t.lowest_ask ?? "?"}` :
      `- ${t.t} ${t.k} ${t.s} ${t.sym} @ $${t.fill} (${t.by}${t.added ? ", added at -10%" : ""}) → **${t.result_pct >= 0 ? "+" : ""}${t.result_pct}%** · ${t.why} · ${t.minutes} min · best ${t.best_pct}% worst ${t.worst_pct}%`);
    const aw = all.filter((t) => t.result_pct > 0).length;
    L.push("", `**Since Dec 3:** ${all.length} trades, ${aw} won · paper $${START} → $${Math.round(this.st.balance).toLocaleString("en-US")} (every fill) · $${Math.round(this.st.ask_balance).toLocaleString("en-US")} (ask fills only)`);
    fs.mkdirSync(path.join(DIR, "summaries"), { recursive: true });
    fs.writeFileSync(path.join(DIR, "summaries", `${this.day}.md`), L.join("\n") + "\n");
    return L;
  }
}

module.exports = { DegenShadow, itmSym };
