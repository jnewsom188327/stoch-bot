// VOLUME TAG, LOG-ONLY (Dec 22): tags each active-setup signal "volume yes/no" and compares how the two did. Yes = the signal's side
// (calls for a call, puts for a put) was at least 47.5% of the option volume in the saved strikes over the last 5 minutes, the signal
// minute included. Entry and stop are the setup's current ones, +10% target, 60 min max. Never blocks or places a trade.
// Found on Dec 1-21 (26-1 with it vs 60-12 without it, one at a time), so only days from SINCE on are a fair test.
const fs = require("fs");
const { triggerOk, yes, view, ENTRY, hm2tod } = require("./core");
const { runPlan, PLANS } = require("./exits");
const SINCE = "2026-12-22", MIN_SHARE = 0.475;

function share(bars, m) {
  let mine = 0, all = 0;
  for (const [osi, rows] of Object.entries(bars.opt || {})) {
    const cp = osi.slice(-9, -8);
    for (const r of rows) if (r[0] >= m.tod - 4 && r[0] <= m.tod) { all += r[5] || 0; if (cp === m.s) mine += r[5] || 0; }
  }
  return all ? mine / all : null;
}

function result(m, s, window) {
  const P = view(m.P, 1e9), en = ENTRY[s.entry.type](P, 0, s.entry.under_pct);
  if (!en || en === "wait") return null;
  const start = m.tod + en.i;
  if (start < hm2tod(window[0]) || start >= hm2tod(window[1])) return null;
  const px = m.e * (1 + en.p / 1000) + 0.01, R = (a, j) => (m.e * (1 + a[j] / 1000)) / px - 1, sl = s.exit.stop_pct;
  if (s.entry.type === "bid_under" && R(P.l, en.i) <= -sl / 100) return (-sl / 100 - 0.01 / px) * px * 100; // stopped on the fill bar
  const h = [], l = [], c = [];
  for (let j = en.i + 1; j < Math.min(P.n, en.i + 61); j++) { h.push(R(P.h, j)); l.push(R(P.l, j)); c.push(R(P.c, j)); }
  return c.length ? runPlan({ h, l, c, px, slip: 0.01 / px }, PLANS.find((p) => p.id === `10/-${sl}`)).v * px * 100 : null;
}

function volTagReport({ marks, rb, setups, disabled, day, files }) {
  const on = setups.filter((s) => !disabled[s.id]).sort((a, b) => rb.priority.indexOf(a.id) - rb.priority.indexOf(b.id));
  const file = Object.fromEntries(files.map((f) => [f.day, f.file])), cache = {}, rows = [], seen = new Set();
  for (const m of marks) {
    if (m.d < SINCE || m.d > day || !m.P || !file[m.d]) continue;
    const s = on.find((x) => triggerOk(m, x.trigger) && x.require.every((a) => yes(m, a)));
    const key = `${m.d}|${m.tod}|${m.s}`; // two marks on the same minute and side are one trade
    if (!s || seen.has(key)) continue;
    seen.add(key);
    const g = result(m, s, s.id.startsWith("swing") ? ["12:00", "15:00"] : rb.account.entry_window);
    if (g === null) continue;
    const bars = cache[m.d] || (cache[m.d] = JSON.parse(fs.readFileSync(file[m.d])));
    const v = share(bars, m);
    if (v !== null) rows.push({ d: m.d, tod: m.tod, side: m.s, id: s.id, v, g });
  }
  const money = (x) => `${x < 0 ? "-" : "+"}$${Math.abs(x).toFixed(0)}`;
  const cell = (R) => (R.length ? `${R.filter((r) => r.g > 0).length}-${R.filter((r) => r.g <= 0).length} · ${money(R.reduce((a, r) => a + r.g, 0))}` : "–");
  const yn = (R, y) => R.filter((r) => (r.v >= MIN_SHARE) === y), today = rows.filter((r) => r.d === day);
  const clock = (t) => `${Math.floor((t + 570) / 60)}:${String((t + 570) % 60).padStart(2, "0")}`;
  return ["", "### Volume tag (log-only): was the signal's side at least 47.5% of the last 5 minutes' option volume?",
    `Every active-setup signal since ${SINCE}, each counted alone (not one at a time; same minute and side once), 1 contract. Won-lost · dollars.`,
    "| | volume yes | volume no |", "|---|---|---|", `| today | ${cell(yn(today, true))} | ${cell(yn(today, false))} |`,
    `| since ${SINCE} | ${cell(yn(rows, true))} | ${cell(yn(rows, false))} |`,
    ...today.map((r) => `- ${clock(r.tod)} ${r.side === "C" ? "call" : "put"} ${r.id}: volume ${r.v >= MIN_SHARE ? "yes" : "no"} (${(r.v * 100).toFixed(0)}%), ${money(r.g)}`)];
}
module.exports = { volTagReport, share, SINCE };
