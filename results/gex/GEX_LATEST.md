# GEX latest

2026-11-30 10:33:56 ET. Log only. This run places no orders.

Sign convention: dealers long calls (call GEX positive) and short puts (put GEX negative). Dollar GEX is the hedge notional for a 1% move in the underlying. Open interest is the overnight print, so this is an estimate.

SPY: spot above the 0DTE flip by 67.17 pts (9.21%); nearest wall is the call wall at 730.00, 0.74 pts (0.10%) away.
QQQ: spot above the 0DTE flip by 0.22 pts (0.03%); the call wall and the put wall are the same distance, 3.93 pts (0.60%) away.

SPY top |GEX| strikes: 727.00 ($461.13M), 728.00 ($218.56M), 729.00 ($172.50M).
QQQ top |GEX| strikes: 655.00 ($153.71M), 630.00 ($58.36M), 650.00 ($56.31M).

|  | SPY | QQQ |
|---|---:|---:|
| Spot | 729.26 | 653.93 |
| 0DTE flip | 662.09 | 653.71 |
| All-expiry flip |  | 654.34 |
| 0DTE call wall | 730.00 | 650.00 |
| 0DTE put wall | 727.00 | 650.00 |
| Net GEX 0DTE | -$1.26B | $68.02M |
| Net GEX all | -$668.18M | $247.01M |
| Vol-adj net 0DTE | -$6.40B | -$493.74M |
| Vol-adj net all | -$5.94B | -$424.22M |
| Missing greeks | 410/946 | 357/932 |
| OI used | 1076439 | 707336 |

The one-line reading uses the 0DTE flip and walls when that expiry is in the snapshot. CSV distances are level minus spot: positive means the level is above spot.

Pine defaults: `results/gex/GEX_PINE_SNIPPET.txt`.
