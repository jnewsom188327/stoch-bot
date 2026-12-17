#!/usr/bin/env python3
"""Variable scan (LOG-ONLY, never trades, never changes a rule). Dec 16, user: "add ... to the daily review's tally. All variables."

Every mark in <bot>/marks_log.csv joined to its outcome in <bot>/exits_log.csv (one entry type, graded +10% before -25%),
then every logged variable is scored: win rate and average for each value. Yes/no readings as is, text readings by value,
numbers in thirds (cut points from all the data), plus a few combos. A value is "steady" when it beats (or trails) the
baseline by 5+ points in BOTH halves of the days, so one lucky week can't make the list.

  python3 spy0dte/vibe/variable_scan.py [bot_dir=vibe] [entry=first_green_close] [since=2026-12-01]
"""
import csv, collections, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
BOT = sys.argv[1] if len(sys.argv) > 1 else "vibe"
ENTRY = sys.argv[2] if len(sys.argv) > 2 else "first_green_close"
SINCE = sys.argv[3] if len(sys.argv) > 3 else "2026-12-01"
D = os.path.join(HERE, "..", BOT)
GRADE = "10/-25"
SKIP = {"day", "time", "mark_price", "contract", "matched", "taken", "skip", "fill", "exit", "result_pct", "minutes_held",
        "exit_reason", "spread_entry", "spread_exit", "seen_late_min"}
KIND = {"white dot": "D", "arrow": "A", "pane arrow": "P"}


def num(x):
    try:
        return float(x)
    except (TypeError, ValueError):
        return None


def tod(t):
    h, m = map(int, t.split(":"))
    return (h + 12 if h < 9 else h) * 60 + m


marks = list(csv.DictReader(open(os.path.join(D, "marks_log.csv"))))
by_key = {}
for r in marks:
    if r["day"] < SINCE:
        continue
    by_key[(r["day"], r["time"], KIND.get(r["kind"], r["kind"]), r["chart"] or "", (r["side"] or "?")[0].upper())] = r
rows = []
for e in csv.DictReader(open(os.path.join(D, "exits_log.csv"))):
    if e["entry"] != ENTRY or e["day"] < SINCE or e.get(GRADE, "") == "":
        continue
    m = by_key.get((e["day"], e["time"], e["kind"], e["chart"] or "", e["side"]))
    if m:
        rows.append((m, float(e[GRADE])))
if not rows:
    sys.exit(f"no marks joined for {BOT} since {SINCE}")
days = sorted({m["day"] for m, _ in rows})
mid = days[(len(days) - 1) // 2]  # first half = days up to and including mid
won = lambda xs: sum(1 for x in xs if x > 0) / len(xs) if xs else None
base = won([v for _, v in rows])

# derived readings: time of day, "my way" versions of the side-specific numbers, combos
for m, _ in rows:
    t = tod(m["time"])
    m["hour"] = "1) 9:45-10:30" if t < 630 else "2) 10:30-12" if t < 720 else "3) 12-1" if t < 780 else "4) 1-3"
    call = m["side"] == "call"
    my, other = ("call", "put") if call else ("put", "call")
    for k in ("vf_fear", "vf_greed", "cvf_fear", "cvf_greed"):
        m[f"my_chart_{k}"] = m.get(f"{my}_{k}", "")
    cv, pv = num(m.get("flow_call_vol15")), num(m.get("flow_put_vol15"))
    m["flow15_my_side_ratio"] = (cv / pv if call else pv / cv) if cv and pv else ""
    tm = num(m.get("ttm_mom"))
    m["ttm_mom_my_way"] = (tm if call else -tm) if tm is not None else ""
    m["ran_hard x side"] = f"ran_hard={m.get('ran_hard')} {m['side']}"
    m["ran_hard x ttm"] = f"ran_hard={m.get('ran_hard')} ttm {m.get('ttm_squeeze') or '?'}"
    m["kind x side"] = f"{m['kind']} {m['side']}"
    if m["kind"] == "pane arrow":  # pane marks by chart (SPY / call chart / put chart) and side
        m["pane chart x side"] = f"{m['chart']} pane {m['side']}"
    # turnarounds: the flush-then-turn readings, crossed with the mark kind
    m["kind x ran_hard"] = f"{m['kind']} ran_hard={m.get('ran_hard')}"
    m["kind x near_extreme"] = f"{m['kind']} near_extreme={m.get('near_extreme')}"
    m["ran_hard x stalled"] = f"ran_hard={m.get('ran_hard')} stalled={m.get('stalled')}"
    m["any reversal reading"] = "1" if "1" in (m.get("reversal"), m.get("vixfix_reversal")) else "0"

cols = [c for c in rows[0][0].keys() if c not in SKIP]
out = []
for c in cols:
    vals = [m.get(c, "") for m, _ in rows]
    present = [v for v in vals if v not in ("", None)]
    if len(present) < 25:
        continue
    nums = [num(v) for v in present]
    if all(x is not None for x in nums) and len(set(nums)) > 3:  # numbers: thirds
        s = sorted(nums)
        c1, c2 = s[len(s) // 3], s[2 * len(s) // 3]
        if c1 == c2:
            continue
        key = lambda v, c1=c1, c2=c2: None if num(v) is None else (f"low <{c1:g}" if num(v) < c1 else f"mid {c1:g}-{c2:g}" if num(v) < c2 else f"high >={c2:g}")
    else:
        if len(set(present)) > 10:
            continue
        key = lambda v: v if v not in ("", None) else None
    g = collections.defaultdict(list)
    for m, v in rows:
        k = key(m.get(c, ""))
        if k is not None:
            g[k].append((m["day"] <= mid, v))
    if len(g) < 2:
        continue
    for k, L in g.items():
        a = [v for h, v in L if h]
        b = [v for h, v in L if not h]
        if len(L) < 20 or len(a) < 6 or len(b) < 6:
            continue
        w, wa, wb = won([v for _, v in L]), won(a), won(b)
        steady = (wa - base >= 0.05 and wb - base >= 0.05) or (base - wa >= 0.05 and base - wb >= 0.05)
        out.append((w, len(L), c, str(k), wa, wb, sum(v for _, v in L) / len(L), steady))

out.sort(key=lambda r: -r[0])
print(f"## Variable scan · {BOT} · since {SINCE} · {len(rows)} marks · {len(days)} days ({days[0]} to {days[-1]})")
print(f"Every mark bought at '{ENTRY}', graded +10% before -25% (not the live exit). Baseline: {base:.0%} won. "
      f"Halves: {days[0]}..{mid} / after. **Steady** = 5+ points from the baseline in both halves.\n")
hdr = "| variable | value | marks | won | 1st half / 2nd half | avg | |\n|---|---|---|---|---|---|---|"
fmt = lambda r: f"| {r[2]} | {r[3]} | {r[1]} | {r[0]:.0%} | {r[4]:.0%} / {r[5]:.0%} | {r[6]:+.1f}% | {'**steady**' if r[7] else ''} |"
print("### Steady helpers (best first)\n" + hdr)
for r in [r for r in out if r[7] and r[0] > base]:
    print(fmt(r))
print("\n### Steady hurters (worst last)\n" + hdr)
for r in [r for r in out if r[7] and r[0] < base]:
    print(fmt(r))
print("\n### Every variable and value\n" + hdr)
for r in sorted(out, key=lambda r: (r[2], r[3])):
    print(fmt(r))
