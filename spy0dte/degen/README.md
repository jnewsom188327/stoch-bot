# Degenerate account (plan, Dec 3)

A separate small account that grows hard and fast on one Edge Stress Test style, banks profits, and keeps $5–10k running. Not built yet. Nothing here trades.

## The style

Edge Stress Test "Best every mark" (the max money pick with a worst drop under 30%):
every mark (arrows, white dots, pane arrows) · all day · Vix Fix reversal (80+) · 1 in the money · bid 5% under the mark · full port · no stop · scale in 2+2 · runner out at 15 min · out on x · breakeven.

Scale in 2+2 means half the contracts go in at the fill. If the contract dips 10% in the first 15 min (and there's no x), the other half goes in. Once it trades 1% above the first price, the added half sells. The rest is the runner.

## Step 1: the early cut (done Dec 3). Result: don't use it.

`ST=<folder with the stress test's marks.json + itm.json> node spy0dte/degen/run.js 0.02` (0.02 = $0.02 slippage each way)

| Nov 3 – Dec 2, $2,000 start, $0.02 slip | end | trades | won | worst drop |
|---|---|---|---|---|
| **no cut** | **$57,154** | 39 | 87% | 30% |
| cut if it traded −20% in the first 5 min | $17,627 | 40 | 73% | 33% |
| cut if still −20% at minute 5 | $25,456 | 39 | 82% | 30% |
| cut if −20% and minute 5 is red | $32,843 | 39 | 82% | 33% |
| cut if still −10% at minute 5 | $17,662 | 39 | 74% | 33% |
| cut if it traded −30% in the first 5 min | $27,199 | 39 | 82% | 30% |

No version of the cut helps, and it's worse in both halves (Nov 3–16 and Nov 17–Dec 2). This style makes its money by buying the dip, so an early dip is the setup working. 6 of its 34 winners first dropped 31–56%. On the 3 days after the style was picked (Nov 30 – Dec 2), the cut-at-−20% version did slightly better: $2,381 vs $2,254 on 5 trades, which is too few to mean anything.

What the history shows instead:
- No trade lost more than 31%. Over 39 trades there were 5 losers (−31, −21, −15, −6, −1) and never two losses in a row.
- Most wins are small: the median trade is +3%. Only 8 trades made +20% or more (top +96%). It's a dip-buy scalp that compounds, not a big-winner catcher.
- **Fills decide everything.** With no slippage the result is $122k, and with $0.02 it's $57k. The test assumes the 5%-under bid fills once the contract trades a cent under it. On the vibe trader, the arrow bids mostly didn't fill live. This is the main risk, and the dry run has to measure it.

## Sizing ($0.02 slip, Nov 3 – Dec 2)

| start | 50% per trade | 75% | 100% |
|---|---|---|---|
| $1,000 | $5,316 (drop 14%) | $14,285 (21%) | $25,335 (30%) |
| $2,000 | $11,500 (14%) | $27,969 (23%) | $57,154 (30%) |

At 25% per trade, a $1,000 account can't afford one in-the-money contract on most trades.

## Next steps (each needs your OK)

1. **Dry run (built, PR #126):** `shadow.js` runs inside the SPY vibe bot. It's paper only and places no orders, and any error in it is logged and ignored, so it can't stop the bot. On every mark with the Vix Fix reversal (10:01 AM – 3:00 PM) it quotes the 1-ITM contract and bids 5% under the mid for 6 min. Then it runs the scale-in, x, runner and breakeven exits on the bids it polls.
   - Each fill is logged two ways: "ask" (the ask reached the bid, a real fill) and "bar" (only a bar traded under it, which is the stress test's assumption).
   - Files: `state.json`, `trades.csv` (includes the lowest ask on bids that didn't fill), `summaries/<day>.md`. The summary is also added to the SPY bot's daily summary.
   - Differences from the stress test:
     - Minutes are counted on the clock from the fill, not by bars.
     - The add at −10% is blocked only by an x that has already printed. The test knows about an x up to 10 min ahead.
   - Turn it off with the `DEGEN=no` env. Run it 1 week.
2. **Go live only if the dry-run fills look like the test's** (most bids fill and the small wins hold after real spreads). Use a separate account: a second Robinhood agentic account if possible, else Alpaca.
3. **Live rules:**
   - Fixed start stake.
   - Size at 75–100% (the drop history above).
   - Bank 25% each time the account doubles.
   - Kill switch at −40% from peak.
   - Track how it does by day type (fast vs slow tape, trend vs chop).
