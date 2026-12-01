// Settings the bot (vibebot.js) and the daily review (vibe/review.js) share.
// dot_put_stall stays off (user's call, Dec 1): first_dots is computed live (vibe/readings.js) and logged on every white dot, but live it also
// counts dots the chart page saved no reading for (blank = no in the backtest); on Nov 3-30 those added 6 trades, 2 won. To trade it: {}.
const DISABLED = { dot_put_stall: "off for now (live first_dots also counts dots the backtest had no reading for)" };
module.exports = { DISABLED };
