// BIAS GATE (Dec 18, user: "we can't buy puts on a day like today. Literal Santa rally happening. Gotta make the bot smarter").
// Reads dealer positioning + flow at the moment of an entry and refuses a trade that fights all of it.
// Four signs, each +1 (bullish), -1 (bearish) or 0 (neutral); null when the data isn't there:
//   dealer the dashboard's map (js/gamma.js, volume gamma): long gamma (spot above the flip, dealers lean against moves) with the
//          gold magnet MAG_PCT+ above spot = +1 (pulled up, support under price), magnet MAG_PCT+ below = -1. Short gamma (below the
//          flip: "moves run") = 0, the other signs decide. Dec 18 12:16: spot ~726 over the 725 floor, magnet 727.41, flip 716.59 -> +1.
//   flow   option premium bought in the last 15 min (Public chain, volume x mid): calls >= FLOW_X x puts = +1, puts >= FLOW_X x calls = -1
//   vwap   SPY above VWAP and VWAP rising over 15 min = +1; below and falling = -1
//   skew   25-delta put IV minus call IV over 15 min: falling by SKEW_PTS (calls getting bid) = +1, rising = -1
// A put is blocked when at least NEED signs are bullish; a call when at least NEED are bearish.
// Thresholds are a starting point picked by hand (not fitted); every check is logged ("bias_gate") so they can be tuned on paper.
const MAG_PCT = 0.05, FLOW_X = 2, SKEW_PTS = 0.005, NEED = 3, WIN = 15;

function vwapSeries(bars) {
  let pv = 0, v = 0;
  return bars.map((b) => { const tp = (+b.high + +b.low + +b.close) / 3, vol = +b.volume || 0; pv += tp * vol; v += vol; return v ? pv / v : tp; });
}

function bias({ spot, spyBars, chain }) {
  const signs = { dealer: null, flow: null, vwap: null, skew: null }, info = {};
  if (spyBars && spyBars.length >= WIN + 1) {
    const vw = vwapSeries(spyBars), now = vw[vw.length - 1], then = vw[vw.length - 1 - WIN];
    info.vwap = Math.round(now * 100) / 100;
    signs.vwap = spot > now && now > then ? 1 : spot < now && now < then ? -1 : 0;
  }
  const c = chain && chain.view ? chain.view(WIN) : null;
  if (c) {
    if (c.regime && spot > 0) {
      info.regime = c.regime; info.flip = c.flip == null ? null : Math.round(c.flip * 100) / 100; info.magnet = c.magnet == null ? null : Math.round(c.magnet * 100) / 100; info.floor = c.floor; info.ceiling = c.ceiling;
      const d = c.magnet != null ? ((c.magnet - spot) / spot) * 100 : null;
      signs.dealer = c.regime !== "long" || d == null ? 0 : d >= MAG_PCT ? 1 : d <= -MAG_PCT ? -1 : 0;
    }
    if (c.callPrem != null && c.putPrem != null && c.callPrem + c.putPrem > 0) {
      info.call_prem_k = Math.round(c.callPrem / 1000); info.put_prem_k = Math.round(c.putPrem / 1000);
      signs.flow = c.callPrem >= FLOW_X * c.putPrem ? 1 : c.putPrem >= FLOW_X * c.callPrem ? -1 : 0;
    }
    if (c.skewChg != null) { info.skew_chg = Math.round(c.skewChg * 10000) / 10000; signs.skew = c.skewChg <= -SKEW_PTS ? 1 : c.skewChg >= SKEW_PTS ? -1 : 0; }
  }
  const vals = Object.values(signs).filter((x) => x != null);
  return { bull: vals.filter((x) => x > 0).length, bear: vals.filter((x) => x < 0).length, have: vals.length, signs, ...info };
}

// why a trade on `side` ("call" | "put") is against the bias, or null
function against(b, side) {
  if (!b) return null;
  const n = side === "put" ? b.bull : b.bear;
  if (n < NEED) return null;
  const on = Object.entries(b.signs).filter(([, v]) => v === (side === "put" ? 1 : -1)).map(([k]) => k).join("+");
  return `dealer positioning against ${side}s (${n}/${b.have} ${side === "put" ? "bullish" : "bearish"}: ${on})`;
}

module.exports = { bias, against, vwapSeries, NEED };
