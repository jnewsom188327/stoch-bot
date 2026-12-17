# 1DTE paper twin
Paper only, no orders. `watch.js` runs beside the Robinhood vibe trader, reads its log, and on each fill follows the 0DTE
contract and the next-day contract on live Public quotes with the same exit rules. `trades.csv` has one row per trade,
`summaries/<day>.md` the daily totals and the full-port "degen" accounts from $500.
Compare `pct_0dte` with `live_pct` first: it shows how close the paper fills are to real ones.
