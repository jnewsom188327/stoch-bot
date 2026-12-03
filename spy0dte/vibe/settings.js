// Settings the bot (vibebot.js) and the daily review (vibe/review.js) share.
// dot_put_stall stays off (user's call, Dec 1): first_dots is computed live (vibe/readings.js) and logged on every white dot, but live it also
// counts dots the chart page saved no reading for (blank = no in the backtest); on Nov 3-30 those added 6 trades, 2 won. To trade it: {}.
// spy_pane_put_strong log-only (Dec 3, user approved): 13 of 17 (76%) on Nov 3 - Dec 2, 5 of 8 (-27%) since Nov 17, under the ~71-80%
// a +10/-25 exit needs and the review's 80% flag. The daily review keeps scoring it (setups table, "off").
const DISABLED = {
  dot_put_stall: "off for now (live first_dots also counts dots the backtest had no reading for)",
  spy_pane_put_strong: "log-only from Dec 3 (76% won, 5 of 8 since Nov 17)",
};
module.exports = { DISABLED };

// LOG-ONLY setups (never traded): scored every day by the daily review (vibe/review.js) from Dec 2, 2026 on.
// Promote one only with the user's OK, after 85%+ won on 15+ NEW trades (days after "since").
// Dec 1: the only combo from the Nov 3-Dec 1 search that held on days it wasn't picked from (walk-forward both ways):
// put-chart pane puts WITH the trend and no chart running against on the user's Clean VF, first green 1-min close.
// cvf_ok = no chart (SPY, the 1-OTM call, the 1-OTM put) has Clean VF running against the trade (the old live bot's filter).
const TREND_TRIGGERS = [{ mark: "white dot", side: "call" }, { mark: "white dot", side: "put" }, { mark: "pane arrow", side: "call" }, { mark: "pane arrow", side: "put" }];
const BOUNCE_TRIGGERS = [{ mark: "pane arrow", side: "call" }];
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
  // Dec 3 (user: "yes"): bounce calls - the Dec 2 10:24-10:41 SPY calls ran 105%+ with ran hard + stalled + fear/greed 80+ but no
  // Vix Fix reversal reading, so no setup took them. Pane arrows (any chart), calls. Nov 3 - Dec 2, one signal per minute:
  // 5% bid +10/-25 52/59 (88%, +5.8%); +10/-50 56/59 (95%, +7.5%), 97% / 93% in the two halves, 17 days.
  { id: "bounce_calls", since: "2026-12-03", name: "Bounce calls · pane arrows, ran hard + stalled + fear/greed 80+ (no Vix Fix needed) · 5% bid · +10/-25",
    triggers: BOUNCE_TRIGGERS, require: ["ran_hard", "stalled", "fg80"], entry: "bid_under" },
  { id: "bounce_calls_50", since: "2026-12-03", name: "Bounce calls · same · 5% bid · +10/-50 (wider stop)",
    triggers: BOUNCE_TRIGGERS, require: ["ran_hard", "stalled", "fg80"], entry: "bid_under", exit: { stop_pct: 50, trim: { at_pct: 10 } } },
  { id: "bounce_calls_shade", since: "2026-12-03", name: "Bounce calls · + background OK · first green close · +10/-50",
    triggers: BOUNCE_TRIGGERS, require: ["ran_hard", "stalled", "fg80", "shade_ok"], entry: "first_green_close", exit: { stop_pct: 50, trim: { at_pct: 10 } } },
];
module.exports.SHADOW = SHADOW;
