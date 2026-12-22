// OLD vs NEW ENTRY, LOG-ONLY (Dec 22): the same signals, bought the new way (8% under the signal price, -25% stop) and the way the
// setup bought before (rulebook entry.was). +10% target, 60 min max, 1-min bars (a touch counts as a fill). Never trades.
const { triggerOk, yes, view, ENTRY, hm2tod } = require("./core");
const { runPlan, heat, PLANS } = require("./exits");
const SINCE = "2026-12-22";

// the trade's path in % of the fill, for an entry with its own bid depth
function path(m, type, under, window) {
  const P = view(m.P, 1e9), en = ENTRY[type](P, 0, under);
  if (!en || en === "wait") return null;
  const start = m.tod + en.i;
  if (start < hm2tod(window[0]) || start >= hm2tod(window[1])) return null;
  const px = m.e * (1 + en.p / 1000) + 0.01, end = Math.min(P.n, en.i + 61), R = (a, j) => (m.e * (1 + a[j] / 1000)) / px - 1;
  const h = [], l = [], c = [];
  for (let j = en.i + 1; j < end; j++) { h.push(R(P.h, j)); l.push(R(P.l, j)); c.push(R(P.c, j)); }
  return c.length ? { h, l, c, px, slip: 0.01 / px } : null;
}

function bid8Report({ marks, rb, setups, disabled, day }) {
  const plan = (sl) => PLANS.find((p) => p.id === `10/-${sl}`);
  const on = setups.filter((s) => !disabled[s.id] && s.entry.was).sort((a, b) => rb.priority.indexOf(a.id) - rb.priority.indexOf(b.id));
  const rows = [];
  for (const m of marks) {
    if (m.d < SINCE || m.d > day || !m.P) continue;
    const s = on.find((x) => triggerOk(m, x.trigger) && x.require.every((a) => yes(m, a)));
    if (!s) continue;
    const win = s.id.startsWith("swing") ? ["12:00", "15:00"] : rb.account.entry_window, was = s.entry.was;
    rows.push({ d: m.d, old: [path(m, was.type, was.under_pct, win), was.stop_pct], now: [path(m, s.entry.type, s.entry.under_pct, win), s.exit.stop_pct] });
  }
  const cell = (R, k) => {
    const T = R.map((r) => r[k]).filter((x) => x[0]);
    if (!T.length) return "–";
    const v = T.map(([t, sl]) => runPlan(t, plan(sl)).v * 100), h = T.map(([t]) => heat(t).before10).filter((x) => x != null);
    const sum = v.reduce((a, b) => a + b, 0), avg = h.length ? (h.reduce((a, b) => a + b, 0) / h.length) * 100 : null;
    return `${v.filter((x) => x > 0).length}/${v.length} · ${sum >= 0 ? "+" : ""}${sum.toFixed(0)}%${avg == null ? "" : ` · heat ${avg.toFixed(0)}%`}`;
  };
  return ["", "### New entry (8% under, −25%) vs the old entry (log-only)", `Active setups' signals since ${SINCE}. Won/filled · sum of each trade's % · average heat on winners.`,
    "| | old entry and stop | new: 8% under, −25% |", "|---|---|---|", `| today | ${cell(rows.filter((r) => r.d === day), "old")} | ${cell(rows.filter((r) => r.d === day), "now")} |`,
    `| since ${SINCE} | ${cell(rows, "old")} | ${cell(rows, "now")} |`];
}
module.exports = { bid8Report };
