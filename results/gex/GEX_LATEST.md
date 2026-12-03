# GEX latest

2026-12-03 10:26:31 ET. Log only. This run places no orders.

Sign convention: dealers long calls (call GEX positive) and short puts (put GEX negative). Dollar GEX is the hedge notional for a 1% move in the underlying. Open interest is the overnight print, so this is an estimate.

SPY: no 0DTE gamma flip (cumulative GEX did not cross zero); nearest wall is the put wall at 735.00, 0.63 pts (0.09%) away.
QQQ: spot below the 0DTE flip by 1.61 pts (0.24%); nearest wall is the call wall at 665.00, 3.03 pts (0.45%) away.

SPY top |GEX| strikes: 745.00 ($288.38M), 740.00 ($248.37M), 743.00 ($181.03M).
QQQ top |GEX| strikes: 670.00 ($241.20M), 680.00 ($113.80M), 665.00 ($101.83M).

|  | SPY | QQQ |
|---|---:|---:|
| Spot | 735.63 | 668.03 |
| 0DTE flip |  | 669.64 |
| All-expiry flip | 743.99 | 673.36 |
| 0DTE call wall | 740.00 | 665.00 |
| 0DTE put wall | 735.00 | 661.00 |
| Net GEX 0DTE | -$7.52M | $135.51M |
| Net GEX all | $1.06B | $410.77M |
| Vol-adj net 0DTE | $8.46B | $3.39B |
| Vol-adj net all | $10.06B | $3.48B |
| Missing greeks | 330/916 | 268/902 |
| OI used | 978027 | 675834 |

The one-line reading uses the 0DTE flip and walls when that expiry is in the snapshot. CSV distances are level minus spot: positive means the level is above spot.

Pine defaults: `results/gex/GEX_PINE_SNIPPET.txt`.
