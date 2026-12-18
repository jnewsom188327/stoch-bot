# Bias gate backtest · 2026-12-18

Gate: refuse a put when 3+ of 4 signs are bullish (dealer magnet in long gamma, 15-min premium flow ≥2×, above a rising VWAP, 25-delta skew falling); refuse a call when 3+ are bearish.
Dealer map rebuilt from the saved option bars (≈7–15 strikes a side, last trade as price, volume weight): an approximation of the live gate.
Days with option volume (needed for the dealer map and flow): 32 (2026-11-03 – 2026-12-17).

## Part 1 · Nov 3–30 · Rulebook as it ships today (16 setups off)

| | trades | won | lost | win rate | sum of trade % | avg % | $1,000 grows to |
|---|---|---|---|---|---|---|---|
| without gate | 148 | 117 | 31 | 79% | 851.2% | 5.8% | $7,933 |
| **with gate** | 137 | 108 | 29 | **79%** | 769.3% | 5.6% | **$7,097** |

Trades the gate removed: 14 (2 losers, 12 winners, sum 119%). New trades it let in (account freed): 3 (3 won, sum 37.5%).

| day | time | setup | result | gate's reason |
|---|---|---|---|---|
| 11-04 | 11:50 | dot_put_ranhard_fg_pub | +10% | puts (3/4 bullish: dealer+vwap+skew) |
| 11-04 | 11:53 | dot_put_ranhard_fg_pub | +10% | puts (3/4 bullish: dealer+vwap+skew) |
| 11-04 | 11:57 | rs_arrow_put | +7.5% | puts (3/4 bullish: dealer+vwap+skew) |
| 11-05 | 12:07 | call_pane_vf | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-05 | 12:13 | call_pane_vf | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-06 | 12:50 | rs_pane_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-10 | 10:09 | go_dot_put_bid | +10% | puts (3/4 bullish: flow+vwap+skew) |
| 11-19 | 11:59 | rs_pane_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-19 | 11:59 | call_pane_vf | -0.5% | calls (3/4 bearish: flow+vwap+skew) |
| 11-19 | 1:00 | rs_pane_call | -0.5% | calls (3/4 bearish: flow+vwap+skew) |
| 11-23 | 10:01 | put_pane_rev | +10% | puts (3/4 bullish: dealer+vwap+skew) |
| 11-23 | 12:48 | call_pane_vf | +12.5% | calls (3/4 bearish: flow+vwap+skew) |
| 11-25 | 1:28 | dot_put_ranhard_fg_pub | +10% | puts (3/4 bullish: flow+vwap+skew) |
| 11-30 | 12:56 | go_pane_put_bid | +10% | puts (3/4 bullish: flow+vwap+skew) |

Let in: 11-06 12:50 call_pane_vf +17.5% · 11-19 1:07 rs_pane_call +10% · 11-19 1:52 rs_pane_call +10%

## Part 1 · Nov 3–30 · Every setup on

| | trades | won | lost | win rate | sum of trade % | avg % | $1,000 grows to |
|---|---|---|---|---|---|---|---|
| without gate | 216 | 153 | 63 | 71% | 665.6% | 3.1% | $2,308 |
| **with gate** | 205 | 146 | 59 | **71%** | 793.1% | 3.9% | **$5,043** |

Trades the gate removed: 26 (9 losers, 17 winners, sum -71.8%). New trades it let in (account freed): 15 (10 won, sum 60.9%).

| day | time | setup | result | gate's reason |
|---|---|---|---|---|
| 11-04 | 11:50 | dot_put_runfg | +8% | puts (3/4 bullish: dealer+vwap+skew) |
| 11-05 | 10:23 | go_dot_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-05 | 10:28 | go_pane_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-05 | 12:07 | call_pane_vf | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-05 | 12:13 | call_pane_vf | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-05 | 12:34 | rs_arrow_call | -50.4% | calls (3/4 bearish: flow+vwap+skew) |
| 11-05 | 1:02 | go_pane_call_bid | +10% |  |
| 11-06 | 12:50 | rs_pane_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-10 | 10:09 | dot_put_runfg | +7.5% | puts (3/4 bullish: flow+vwap+skew) |
| 11-12 | 10:31 | dot_put_stall | -50.7% | puts (3/4 bullish: dealer+vwap+skew) |
| 11-16 | 1:30 | go_pane_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-17 | 10:49 | go_dot_call_bid | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-19 | 10:17 | go_dot_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-19 | 10:24 | go_dot_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-19 | 10:32 | go_pane_call | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-19 | 11:54 | go_pane_call_bid | -50.4% |  |
| 11-19 | 11:59 | call_pane_vf | -0.5% | calls (3/4 bearish: flow+vwap+skew) |
| 11-19 | 1:00 | rs_pane_call | -0.5% | calls (3/4 bearish: flow+vwap+skew) |
| 11-20 | 10:26 | go_pane_call_bid | +10% | calls (3/4 bearish: flow+vwap+skew) |
| 11-23 | 10:07 | rs_dot_put | -50.3% | puts (3/4 bullish: dealer+vwap+skew) |
| 11-23 | 10:20 | go_pane_put | +10% |  |
| 11-23 | 11:44 | rs_arrow_call | +13.3% | calls (3/4 bearish: flow+vwap+skew) |
| 11-23 | 11:57 | rs_pane_put | -0.4% |  |
| 11-23 | 12:00 | put_pane_rev | -36.6% |  |
| 11-23 | 2:08 | dot_put_ranhard_fg_pub | -0.8% |  |
| 11-30 | 12:56 | go_pane_put_bid | +10% | puts (3/4 bullish: flow+vwap+skew) |

Let in: 11-05 12:38 rs_dot_call +7.5% · 11-05 1:00 go_pane_call_bid -0.4% · 11-05 1:00 go_pane_call -0.4% · 11-06 12:50 call_pane_vf +16% · 11-12 10:34 call_pane_trend -0.7% · 11-12 10:45 dot_put_stall +7.8% · 11-19 10:32 go_pane_call_bid -0.4% · 11-19 1:07 rs_pane_call +10% · 11-19 1:52 rs_pane_call +10% · 11-23 10:15 rs_pane_put -50.3% · 11-23 10:27 dot_put_ranhard_fg_pub +10% · 11-23 10:33 go_pane_put_bid +10% · 11-23 10:33 go_pane_put +10% · 11-23 11:59 dot_put_runfg +14.3% · 11-23 2:08 rs_dot_put +17.5%

## Part 2 · Dec 1–17 · trades the vibe bots logged (live and paper)

Checked: 79 of 83 trades (4 have no saved option bars for that day: 2026-12-18).

| | result |
|---|---|
| all checked trades | 79 trades · 67 won / 12 lost (85%) · $260 |
| **gate would have blocked** | 3 trades · 3 won / 0 lost (100%) · $29 |
| **gate would have kept** | 76 trades · 64 won / 12 lost (84%) · $231 |

| day | time | bot | setup | side | result | $ | reason |
|---|---|---|---|---|---|---|---|
| 12-16 | 1:52 | SPY Robinhood | swing_put | put | 2.5% | $5 | puts (3/4 bullish: flow+vwap+skew) |
| 12-17 | 10:09 | SPY Robinhood | dot_put_ranhard_fg_pub | put | 10.1% | $17 | puts (3/4 bullish: dealer+flow+vwap) |
| 12-17 | 10:09 | SPY Public (paper) | dot_put_ranhard_fg_pub | put | 5% | $7 | puts (3/4 bullish: dealer+flow+vwap) |

Losers the gate would NOT have stopped (signs at entry):

- 12-15 11:12 dot_put_shrink_day (put) −$100: bull 1 / bear 1 of 4 · dealer 0, flow 0, vwap −, skew +
- 12-14 10:03 dot_call_curl (call) −$94: bull 3 / bear 0 of 4 · dealer 0, flow +, vwap +, skew +
- 12-15 2:10 rs_pane_put (put) −$76: bull 1 / bear 2 of 4 · dealer 0, flow −, vwap −, skew +
- 12-14 11:09 dot_put_strong (put) −$62: bull 2 / bear 1 of 4 · dealer 0, flow +, vwap −, skew +
- 12-09 11:34 arrow_call_stall (call) −$61: bull 1 / bear 1 of 4 · dealer 0, flow 0, vwap −, skew +
- 12-15 1:22 rs_pane_call (call) −$59: bull 0 / bear 1 of 4 · dealer 0, flow 0, vwap −, skew 0
- 12-09 10:15 call_pane_trend (call) −$52: bull 1 / bear 0 of 4 · dealer 0, flow 0, vwap +, skew 0
- 12-01 10:11 spy_pane_call_vf (call) −$44: bull 1 / bear 1 of 4 · dealer +, flow 0, vwap 0, skew −

