# Live bot (SPY 0DTE, Robinhood): Fade MAIN + Trend your way + Swing Break — approved Nov 29, 2026

The user approved Fade MAIN ("Let it run"), then "max safest" compounding, then "All 3". On Nov 3–25 (0DTE) these three, with the Clean VF filter on Trend and Swing, took 69 trades one at a time and all 69 won (replay). With Trend on strong trends only (Nov 29): 56 trades, all won, 16 of 17 days, and 7 that went 25%+ red instead of 12. Signals come from `shadow.js` (the same code as the shadow log); rules are copied from the Edge Stress Test trackers.

**One trade at a time, first signal wins** (same minute: Fade, then Swing, then Trend). SPY **0DTE**. Entry for all: limit 5% under the Public quote, cancelled after 5 min. Real stop orders at Robinhood.

| | Fade MAIN | Trend your way (Option 2) | Swing Break |
|---|---|---|---|
| Window (signal) | 10:01 – 1:44 | 9:45 – 12:59 | 12:00 – 2:59 |
| Signal | pane arrow **against** the trend line · SPY ran $1.50+ against in 15 min · no new extreme in 5 min · last 3 bodies < 0.8× the 10 before · SPY's side 90+ (10 min) with the other ≤ 20 · the 1-ITM contract's fear 90+ with its greed ≤ 20 · SPY your way on the day 0.3%+ | white dot or pane arrow · SPY trend line your way · agree shading not against | SPY fear (calls) / greed (puts) 95+ with the other ≤ 25, then the first minute both break together · SPY ran $1.00–3.50 against in 15 min |
| Clean VF filter | — | skip if any chart (SPY / call / put) is running against | same |
| Contract | 1 ITM | 1 ITM — **strong trend only** (SPY moved $0.30+ your way in 30 min and EMA13 is $0.10+ past EMA34); weak-trend signals are skipped (Nov 29) | 1 ITM |
| Exit | −75% stop until +20%; then stop +15%, steps up 5% behind each new 5% high; out at 30 min if no +20% | half at +10% (1 contract: all), then breakeven stop, runner out at minute 15; −75% stop; white dot x → out at minute 10; 120 min max | −50% stop until +10%; then stop +5%, steps up 5% behind each new 5% high; out at 30 min if no +10% |

**Size:** 50% of the account per trade, whole contracts; at least 1 contract if it costs 50% or less of the account.
**Safety:** a loss worse than −50%, or 2 losses in a row → live trading switches **off** (dry run) until you run the workflow with `clear_liveoff = yes`. Everything closed by 3:08 PM; the 3:20–3:45 safety close also checks the Robinhood account. Refuses to start if anything is already open there.
**Files:** `spy0dte/fade/` (state, logs, summaries, trades.csv) + a GitHub issue each day. **Stop it yourself:** set `FADE_LIVE` to `"no"` in `.github/workflows/spy0dte_fade.yml`, or disable the workflow.

**Rehearsal** (`node spy0dte/test_fade_mock.js <day> dry|live`, fake Public + fake Robinhood, nothing leaves the machine):
- Nov 19: dry 8 trades, all won ($1,000 → $1,511); live 7 trades, one Swing Break −50.4% stop (2:54 call) → the safety switch turned live off.
- Nov 17: 5 trades, all won (dry $1,218, live $1,214). Nov 24 (dry): Trend 10:12 call −37.9% (filled 4 min late, lower), 12:56 +9%.
- The fake broker quotes the last bar's close, so its entries and the live ratchet see less than real quotes do; the differences from the tracker (which uses each minute's open/high) are the main risk to watch in the first days.
