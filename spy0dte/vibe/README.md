# Vibe trader (SPY 0DTE, Robinhood)

Replaces the Fade + Trend + Swing live bot (`spy0dte_fade.yml`, now dry run only). Workflow: `.github/workflows/spy0dte_vibe.yml`.

## Rules

`rulebook.json` (read at run time; copied from the Trading Hub's `build/rulebook.json`, 2026-12-01 v2). In short:

- SPY 0DTE, 1 strike out of the money. Entries 9:45 AM – 1:00 PM New York.
- One trade at a time. The first setup to fire wins; same minute → the rulebook's `priority` order.
- 50% of the account per trade, whole contracts, never more than Robinhood's buying power, capped by `VIBE_MAX_CONTRACTS`.
- Green-close entries (`first_green_close`, `dip_then_green`) bid the rule's price + $0.01 for 40 s and never chase. Bidding the ask instead was tested on Nov 3 - Dec 2: 77 entries with 15 losers vs 66 with 6, because it pays up for contracts that would have pulled back. Every buy logs `ask_vs_rule_pct`.
- **Falling-price skip** (Dec 3): a green-close / dip-then-green buy is skipped when the ask is already 10%+ under the rule's price (`FALLING_SKIP_PCT` in `../vibebot.js`). Those signals won 4 of 8 on Nov 3 - Dec 2; skipping them: 58 entries, 2 lost, +509% vs 66, 6 lost, +447%. Skips show in `marks_log.csv` and the summary.
- **Ratchet shadow** (log-only, Dec 3): on every live trade the bot also tracks, on its own polled bids, what "at +10% lock the stop at +10%, raise it 5% per 5% gained, 60 min" would have done. One row per trade in `ratchet_log.csv`. Planned for the second contract once the bot trades 2 (one sells at +10%, one ratchets).
- All out at +10% (resting limit sell placed right after the fill). Stop −25% (bar low, then a marketable sell). 60 min max. Nothing held past 3:25 (the 3:30 safety close stays on).
- Day: stop after 2 losses; a setup that lost once sits out the day; stop if the day gives back a third of a +25% day (`lock_gains`).

| setup | trigger | requires | entry |
|---|---|---|---|
| call_pane_vf | call-chart pane arrow, call | vixfix_reversal | bid 5% under the mark, 5 min |
| spy_pane_call_vf | SPY pane arrow, call | vixfix_reversal | bid 5% under the mark, 5 min |
| dot_put_runfg | white dot, put | ran_hard, fg80 | at the mark |
| **dot_put_stall** | white dot, put | stalled, first_dots | **OFF live** (see below) |
| dot_call_curl | white dot, call | shade_ok, spy_30m_your_way | 5% dip, then first green 1-min close (15 min) |
| put_pane_rev | put-chart pane arrow, put | reversal, two_charts | first green close (10 min) |
| spy_pane_put_rev | SPY pane arrow, put | reversal | first green close (10 min) |
| arrow_call_stall | arrow, call | stalled, pane_with | first green close (10 min) |

**spy_pane_put_strong is log-only** (your call, Dec 3): 13 of 17 (76%), 5 of 8 since Nov 17. It stays in the review's setups table.

**dot_put_stall is off** (your call, Dec 1). Its `first_dots` reading is the Clean VF Calls & Puts page's leans() count: the dot is the 1st, 2nd or 3rd white-dot ("stall") signal on its side today, false before 9:50. The bot computes it live and logs it on every white dot, and it matches the page on all 416 dots where the page saved a reading. But 36 dots in `marks_itm.csv` are blank because the page saved no reading, and the backtest counted those as "no". Live counts them, and on Nov 3–30 that added 6 trades (2 won, 4 stopped): the setup goes 15 of 20 instead of 13 of 14, and the account ends at $12,375 instead of about $13,000. To trade it anyway: `DISABLED = {}` in `../vibebot.js`.

## Switches (repo variables)

- `VIBE_LIVE` = `yes` → real orders on Robinhood. Anything else → **dry run**: same decisions on the live bars, judged exactly like the backtest, with every order it would place in the log.
- `VIBE_MAX_CONTRACTS` → cap per trade (1 if not set).

## Code

- `core.js`: the decisions (setup matching, entry timing, exits, day rules, sizing). Pure; the parity test runs this exact code.
- `readings.js`: live readings, line for line from `parity/readings_reference.py.txt` and the stress test's `itm.js`.
- `live.js`: one day minute by minute (marks → readings → contract paths → core), shared by the bot and the parity replay.
- `extras.js`: logged-only readings (pane background, trend line, Vix Fix, Clean VF, TTM, GEX, flow, VIX/VIX1D).
- `../vibebot.js`: the runner (Public prices, Robinhood orders via `rh.js`, logs).

`pane_with` counts a pane arrow up to 3 minutes *after* the dot/arrow in the backtest. Live, the reading stays pending until those marks are in, and the bot takes the next entry trigger once it turns true (on Nov 3–30 this changed no trade).

## Parity test (required before live)

```
node spy0dte/test_vibe_parity.js                 # A + B + C, about 1 min
node spy0dte/test_vibe_parity.js --decisions-only
node spy0dte/test_vibe_parity.js --marks marks.json   # with the Edge Stress Test's own marks.json
```

- **A, decisions:** `core.js` on the reference's marks + readings vs `parity/rulebook_check.js`. Must match trade for trade.
- **B, readings:** live marks + readings replayed minute by minute on the saved bars vs `parity/marks_itm.csv`.
- **C, live pipeline:** B feeding `core.js`, exactly what the bot does.

Marks are rebuilt from `results/bars_*.json` (Nov 3–25) with `build_day.js`. Nov 30 isn't in the repo's pulls yet, so `parity/bars_2026-11-30.json` holds Robinhood's feed for that day: 134 of the 148 Nov 30 marks are identical to the stress test's, and the reference comes out $20,885 / 87 trades / 82 won against the expected $20,890 / 87 / 82.

Dress rehearsal on a fake broker: `node spy0dte/test_vibe_mock.js 2026-11-24 dry|live` (`MOCK_FAIL_ORDER=3` to test the error flatten).

## Files written each day

`state.json`, `trades.csv`, `marks_log.csv` (every mark, taken or skipped: readings, skip reasons, extras, fill/exit/result), `summaries/<day>.md`, `logs/<day>.jsonl`.

## Daily review (after the close)

`.github/workflows/spy0dte_vibe_review.yml` runs at 4:07 PM New York each weekday:

1. `pull_bars.js` saves today's SPY + nearby 0DTE minute bars from Public to `bars/bars_<day>.json`. This replaces the old Alpaca pull (`daily_bars.yml`), which stopped when that account was deleted.
2. `review.js` replays every saved day through the bot's own pipeline and writes `reviews/<day>.md`, also sent as a GitHub issue:
   - **Verdict:** today vs an average day, under the rules.
   - **Live vs the rules:** trades it missed or added, and fill slippage.
   - **Mark timing:** every matched mark that reached the bot 3+ min late (`marks_log.csv` `seen_late_min`, from Dec 3) or landed on a different strike than the replay. The replay assumes every mark is seen on time, so these explain most live-vs-rules gaps.
   - **Tracked variables:** the falling-price skip, slow-tape results for the 5 setups that lost in slow markets, and the ratchet (replay and the live shadow), each over all days, the last 5 days and today.
   - **Setups on their own:** each setup's record on every signal, and its last 10. A setup under 80% on its last 10 is flagged for half size, under 70% for log only (the rulebook's nightly review). Flags are proposals only.
   - **Weak spots:** losers with their readings, winners skipped because a trade was open, entries that didn't fill.
   - **Possible new setups:** trigger × reading combos at 85%+ on 15+ trades across 5+ days that add 3+ trades the current setups don't take. They're mined from the saved days, so each must keep winning on new days before it's worth adding.

No rule changes without your OK. Run it by hand: `node spy0dte/vibe/review.js 2026-11-30`.
