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
const SHADOW = [
  { id: "put_pane_trend_cvf", since: "2026-12-02", name: "Put-chart pane puts · trend line your way + Clean VF not against · first green close",
    trigger: { mark: "pane arrow", chart: "put", side: "put" }, require: ["trend_your_way", "cvf_ok"], entry: "first_green_close" },
  { id: "put_pane_strong_cvf", since: "2026-12-02", name: "Put-chart pane puts · strong trend + Clean VF not against · first green close",
    trigger: { mark: "pane arrow", chart: "put", side: "put" }, require: ["strong_trend", "cvf_ok"], entry: "first_green_close" },
];
module.exports.SHADOW = SHADOW;
