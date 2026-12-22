// Settings the bot (vibebot.js) and the daily review (vibe/review.js) share.
// dot_put_stall stays off (user's call, Dec 1): first_dots is computed live (vibe/readings.js) and logged on every white dot, but live it also
// counts dots the chart page saved no reading for (blank = no in the backtest); on Nov 3-30 those added 6 trades, 2 won. To trade it: {}.
// spy_pane_put_strong log-only (Dec 3, user approved): 13 of 17 (76%) on Nov 3 - Dec 2, 5 of 8 (-27%) since Nov 17, under the ~71-80%
// a +10/-25 exit needs and the review's 80% flag. The daily review keeps scoring it (setups table, "off").
const DISABLED = {
  put_pane_trend_cvf: "log-only (Dec 22): 4 won 4 lost, -$148 on Nov 3-Dec 21 paper replay; lost in both halves",
  dot_put_stall: "off for now (live first_dots also counts dots the backtest had no reading for)",
  // spy_pane_put_strong back ON from Dec 16 (user: A+ setups): 94% all days, 10 of the last 10.
  // Dec 8 (user approved): cold on both symbols: SPY 77% (58-89%), edge +1.8%, 1 of 5 in the last 5 days (p<0.01); QQQ 80%, 0 of 3.
  // put_pane_trend2 back ON from Dec 16 at 1 contract (user: "put whatever is efficient live"): 49/51 (96%), 10 of the last 10.
  // Dec 9 (user approved): cold on SPY: 4 of the last 10 on the bars, 4 of 9 last 5 days (p=0.01); live 4 of 6, -$39 (Dec 7 -$22, Dec 9 -$52).
  // SPY only: on QQQ it is still 8 of 11 last 5 days and 4 of 5 live, so it keeps trading there.
  call_pane_trend: "log-only from Dec 10 on SPY (cold: 4 of last 10, live 4 of 6 for -$39)",
  // Dec 15 (user approved): on the saved bars 17 of 18 in Nov, 4 of 7 in Dec (avg -6.3%), 1 of 3 in the last 5 days; live Dec 14 -$94.
  dot_call_curl: "log-only from Dec 15 on SPY (cold: 4 of 7 in Dec on the bars, 1 of 3 last 5 days; Dec 14 -$94)",
  // Dec 15 (user: "Fix it"): first live trades both lost at the same 11:16 reversal (SPY -$100, QQQ -$69): bought puts after the drop.
  dot_put_shrink_day: "log-only from Dec 15 (live 0 of 2 for -$169, both at the 11:16 reversal)",
  // Dec 15 close (user: "all the trend and reversal great A+ setups"; A+ = 90%+ and 9 of the last 10): 88%, 7 of the last 10.
  dot_put_runfg: "back burner from Dec 16 (88% all days, 7 of the last 10)",
  // Dec 16 close (user approved the review's list): under A+ (94% all days but 8 of the last 10), cold (3 of 5 last 5 days, p=0.02).
  // Live Dec 16 1 of 1 (+$30). swing_put keeps trading. Back to live at 9 of the last 10.
  swing_call: "back burner from Dec 17 (94% all days, 8 of the last 10; cold 3 of 5 last 5 days)",
  // Dec 18 (user: "whatever makes sense to not get wrecked ... you know the stats"): win-rate ranges under the 83-84% a +10/-25 exit needs.
  rs_dot_put: "log-only from Dec 18 on SPY Robinhood (86% (74-93%) vs 84% break-even, edge +1.5% with a 62% chance above zero; Dec 17 -$52 at 2 contracts)",
  rs_dot_call: "log-only from Dec 18 (88% (74-95%) vs 83% break-even, edge +2.4% with a 69% chance above zero)",
  rs_arrow_call: "log-only from Dec 18 (11 trades, 82% (52-95%), edge -1.1%)",
  // Dec 18 pre-open (user: "any changes let's push"): half-port replay Dec 1-17 through the live pipeline: $1,000 -> $2,645 as shipped,
  // $3,046 with rs_pane_put off (worst drop 18% -> 20%). Dec 12 trades, 6 won, -52.5% summed; the review flagged it (6 of the last 10).
  rs_pane_put: "log-only from Dec 18 (Dec 6 of 12 for -52.5% summed; review flag 6 of the last 10)",
  // spy_pane_call_otw back ON Dec 18 (user: Santa rally, "best mixture for up and downside"): alone on Nov 3-Dec 4, 13/13, 7/7 on up days;
  // it fires on up and chop days, not down days. Dec 17 (up day) live 4/4. Max 1 contract (rulebook).
  // Dec 18 pre-open check: the go_* setups were picked on Dec 1-16. On Nov 3-30 (days they were NOT picked from), each scored alone:
  // all 8 together 28 trades, 21 won (75%), $1,000 -> $437. Only the 5% bid puts held: go_dot_put_bid 9/9, go_pane_put_bid 9/10.
  go_pane_call: "log-only from Dec 18 (Nov out-of-sample 9 of 13, avg -8.6%)",
  go_pane_put: "log-only from Dec 18 (Nov out-of-sample 6 of 8, avg -5.1%)",
  go_dot_call: "log-only from Dec 18 (Nov out-of-sample 7 of 10, avg -8.1%)",
  go_dot_put: "log-only from Dec 18 (Nov out-of-sample 5 of 6, avg -0.1%)",
  go_pane_call_bid: "log-only from Dec 18 (Nov out-of-sample 7 of 11, avg -9.3%)",
  go_dot_call_bid: "log-only from Dec 18 (Nov out-of-sample 3 of 7, avg -22.2%)",
  // Dec 22 (user approved): pause read as reversal.
  go_pane_put_bid: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  go_dot_put_bid: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  arrow_call_stall: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  spy_pane_call_otw: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  call_pane_vf: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  spy_pane_call_vf: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  spy_pane_put_rev: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  put_pane_rev: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
  put_pane_vfrev_two_pub: "log-only from Dec 22 (user: throw out setups that read a pause as a reversal; net negative Dec 1-21 with losses against the 30-min move)",
};
// The QQQ bot (VIBE_DIR=vibe_qqq) has its own list: only what its rulebook trades.
const DISABLED_QQQ = {
  put_pane_trend2: "log-only from Dec 8 (cold: 0 of 3 in the last 5 days; off: same total, red days 2 -> 0 on Nov 3-Dec 7)",
  // Dec 10 (user approved): cold on QQQ: 4 of 7 in the last 5 days (p=0.01), live 3 of 5 for -$122 (Dec 4 and Dec 8 stops).
  // Found on the same QQQ days it was scored on. The daily review keeps scoring it (setups table, "off").
  q_arrow_put_fg_dot: "log-only from Dec 11 (cold: 4 of 7 last 5 days, p=0.01; live 3 of 5 for -$122)",
  // Dec 15 (user approved): live 5 of 7 but -$27 net: the Dec 9 (-$68) and Dec 14 (-$76, 2 contracts) stops erased five +10% wins.
  // Same setup went log-only on SPY on Dec 10 for the same reason.
  call_pane_trend: "log-only from Dec 15 on QQQ (live 5 of 7 for -$27: two stops erased five wins)",
  dot_put_shrink_day: "log-only from Dec 15 (live 0 of 2 for -$169, both at the 11:16 reversal)",
};
// The SPY Public bot (VIBE_DIR=vibe_spy_pub), Dec 15 close (user: A+ setups only).
// rs_dot_put stays ON: the Nov 3-Dec 15 replay with it off ended $4,678 vs $4,875 with it on (same worst drop), so the cold streak
// (7 of the last 10) isn't worth benching.
const DISABLED_SPY_PUB = {};
module.exports = { DISABLED, DISABLED_QQQ, DISABLED_SPY_PUB };

// LOG-ONLY setups (never traded): scored every day by the daily review (vibe/review.js) from Dec 2, 2026 on.
// Promote one only with the user's OK, after 85%+ won on 15+ NEW trades (days after "since").
// Dec 1: the only combo from the Nov 3-Dec 1 search that held on days it wasn't picked from (walk-forward both ways):
// put-chart pane puts WITH the trend and no chart running against on the user's Clean VF, first green 1-min close.
// cvf_ok = no chart (SPY, the 1-OTM call, the 1-OTM put) has Clean VF running against the trade (the old live bot's filter).
const TREND_TRIGGERS = [{ mark: "white dot", side: "call" }, { mark: "white dot", side: "put" }, { mark: "pane arrow", side: "call" }, { mark: "pane arrow", side: "put" }];
const SHADOW = [
  { id: "put_pane_trend_cvf", since: "2026-12-02", name: "Put-chart pane puts · trend line your way + Clean VF not against · first green close",
    trigger: { mark: "pane arrow", chart: "put", side: "put" }, require: ["trend_your_way", "cvf_ok"], entry: "first_green_close" },
  { id: "put_pane_strong_cvf", since: "2026-12-02", name: "Put-chart pane puts · strong trend + Clean VF not against · first green close",
    trigger: { mark: "pane arrow", chart: "put", side: "put" }, require: ["strong_trend", "cvf_ok"], entry: "first_green_close" },
  // Dec 3 (user: "run that log only on a candidate for vibe trader"): the small-win bot's "Trend your way" shadow avenue (Option 2's
  // signal: white dots + pane arrows on any chart, SPY trend line your way, background not against) on the vibe trader's 1-OTM contract.
  // Nov 3 - Dec 2, one signal per minute and side: +10/-25 at a 5% bid 64/88 (73%, +0.3%/trade); +10/-50 81/88 (92%, +5.5%), both
  // halves; the avenue's own 98% comes from its -75% stop and in-the-money strikes. White dots alone, dip then green: 22/23 (mostly
  // trades the current setups already take).
  { id: "trend_avenue", since: "2026-12-03", name: "Trend avenue · dots + pane arrows, trend line your way + background not against · 5% bid · +10/-25",
    triggers: TREND_TRIGGERS, require: ["trend_your_way", "shade_ok"], entry: "bid_under" },
  { id: "trend_avenue_50", since: "2026-12-03", name: "Trend avenue · same · 5% bid · +10/-50 (wider stop)",
    triggers: TREND_TRIGGERS, require: ["trend_your_way", "shade_ok"], entry: "bid_under", exit: { stop_pct: 50, trim: { at_pct: 10 } } },
  { id: "trend_dots_dip", since: "2026-12-03", name: "White dots · trend line your way + background not against · dip then green · +10/-25",
    triggers: [{ mark: "white dot", side: "call" }, { mark: "white dot", side: "put" }], require: ["trend_your_way", "shade_ok"], entry: "dip_then_green" },
  // ran_hard_go went LIVE at 1 contract on Dec 18 (user: "Put it live. At 1."): see go_pane_* / go_dot_* in rulebook.json.
];
module.exports.SHADOW = SHADOW;

// QQQ LOG-ONLY setups (Dec 10, user approved): never traded, scored nightly by the QQQ review (VIBE_DIR=vibe_qqq) from Dec 10 on.
// Picked on Nov 3-30 QQQ marks (85%+ on 15+ over 5+ days), then checked on Dec 1-9 (days they weren't picked from), 1 OTM, +10/-25.
// Arrow puts are not traded on SPY (best combo 78% there) but held on QQQ's new days. Promote only with the user's OK (85%+ on 15+ new trades).
const SHADOW_QQQ = [
  { id: "q_arrow_put_first_dip", since: "2026-12-10", name: "QQQ arrow puts · first of its kind · dip then green",
    trigger: { mark: "arrow", side: "put" }, require: ["first_of_kind"], entry: "dip_then_green" }, // Nov 16/18 (18 days), Dec 6/6
  { id: "q_arrow_put_shrink", since: "2026-12-10", name: "QQQ arrow puts · shrinking · at the mark",
    trigger: { mark: "arrow", side: "put" }, require: ["shrinking"], entry: "at_mark" }, // Nov 15/17, Dec 6/6
  { id: "q_arrow_put_shrink_fg", since: "2026-12-10", name: "QQQ arrow puts · shrinking + fear/greed 80+ · at the mark",
    trigger: { mark: "arrow", side: "put" }, require: ["shrinking", "fg80"], entry: "at_mark" }, // Nov 14/15, Dec 6/6
  // after the 1:00 entry cutoff: any mark on the put side, background not against + both charts agree, 1:00-2:45 PM
  { id: "q_pm_put_shade_two", since: "2026-12-10", name: "QQQ any mark puts · background OK + both charts · dip then green · 1:00-2:45 PM",
    triggers: [{ mark: "white dot", side: "put" }, { mark: "arrow", side: "put" }, { mark: "pane arrow", side: "put" }],
    require: ["shade_ok", "two_charts"], entry: "dip_then_green", window: ["13:00", "14:45"] }, // Nov 35/41, Dec 20/22
];
module.exports.SHADOW_QQQ = SHADOW_QQQ;

// SWING BREAKS, log-only (Dec 11, user: "the full Nov 3 till yesterday run on anything that makes swing break amazing"), scored nightly
// by vibe/swing.js on both bots (SPY and QQQ), never traded. Study, Nov 3 - Dec 10 (SPY 27 days / QQQ 25 days), 1 contract, % on it:
//   every swing break, 1 ITM, next open, ratchet:        SPY 279/350 80% +3.7%   QQQ 292/373 78% +2.8%
//   the old rule (12-3, ran $1-3.50 against), same exit: SPY  74/88  84% +7.3%   QQQ  91/112 81% +5.1%  (Dec: 67% / 75%, fading)
//   Vix Fix reversal reading, same exit:                 SPY  31/35  89% +6.7%   QQQ  48/56  86% +8.0%
//   strong trend your way, 1 ITM, 5% bid, +10/-50:       SPY  28/29  97% +7.9%   QQQ  34/36  94% +6.6%  (both halves, Dec 8/9 and 12/12)
//   strong trend + day your way, same entry, +150/-50 2h: SPY 12/20 +45.6%/trade   QQQ 13/29 +21.7%/trade (lumpy: big wins, -50 stops)
// Strong trend was the one reading that helped every exit on both symbols; a tiny flush (SPY ran under $0.50 against), the day's
// extreme and the background already your way hurt. About 60% of the strong-trend signals are trades the vibe rules don't take.
const SWING = [
  { id: "sw_all", since: "2026-12-11", name: "Every swing break · 1 ITM · next open · ratchet (−50, 30-min cut)",
    strike: "i1", entry: "next_open", exit: { type: "ratchet", arm: 10, stop: 50, cut: 30, hold: 120 } },
  { id: "sw_old_rule", since: "2026-12-11", name: "Old rule: 12-3 PM, ran $1-3.50 against · same", after: 150, run15: [1, 3.5],
    strike: "i1", entry: "next_open", exit: { type: "ratchet", arm: 10, stop: 50, cut: 30, hold: 120 } },
  { id: "sw_vf_reversal", since: "2026-12-11", name: "Vix Fix reversal · same", require: ["vixfix_reversal"],
    strike: "i1", entry: "next_open", exit: { type: "ratchet", arm: 10, stop: 50, cut: 30, hold: 120 } },
  { id: "sw_strong", since: "2026-12-11", name: "**Strong trend your way · 1 ITM · 5% bid · +10/−50**", require: ["strong_trend"],
    strike: "i1", entry: "bid_5_under", exit: { type: "fixed", target: 10, stop: 50, hold: 60 } },
  { id: "sw_strong_big", since: "2026-12-11", name: "Big winner: strong trend + day your way · 1 ITM · 5% bid · +150/−50, 2 hrs", require: ["strong_trend", "day_your_way"],
    strike: "i1", entry: "bid_5_under", exit: { type: "fixed", target: 150, stop: 50, hold: 120 } },
];
module.exports.SWING = SWING;
