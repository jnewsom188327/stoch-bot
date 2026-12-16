// FULL-PORT PAPER ACCOUNTS (Dec 16, 2026, user: "Let's just track side by side bigger fullport on paper too for all.")
// Paper only: never trades, never changes a rulebook, setting or order. Each bot's own rules replayed on the saved bars of every
// day from the start day on (one trade at a time), and each trade's % applied to the WHOLE account (full port), from $500.
// Next to each bot's real exits, the Robinhood bot also runs "pop or cut" (out at 5 min if never +10%; at +10% the stop locks +5%
// and steps 5 behind each new 5% high; -50% stop; Swing Break keeps its own exit).
// A day is scored once its bars are saved (the 4:08 PM review workflow saves them: spy0dte/vibe/bars, spy0dte/vibe_qqq/bars).
// % per trade comes from the replay's 1-contract fills; full port at size would not fill this well past about $25-50k a trade.
//
// Usage: node spy0dte/vibe/fullport_paper.js <out.json> [start YYYY-MM-DD, default 2026-12-16] [start $, default 500]
const fs = require("fs"), path = require("path"), os = require("os"), { spawn } = require("child_process");

const POP = { stop_pct: 50, trim: { at_pct: 10, share: 1 }, cut_if_not_green_by_min: null, hold_min: 120, ratchet: { arm_pct: 10, step_pct: 5, cut_min: 5, no_split: true } };
const BOTS = [
  { id: "rh_now", name: "SPY Robinhood · its exits", env: { VIBE_SYM: "SPY" }, rb: "vibe", off: "DISABLED" },
  { id: "rh_pop", name: "SPY Robinhood · pop or cut", env: { VIBE_SYM: "SPY" }, rb: "vibe", off: "DISABLED", pop: true },
  { id: "pub", name: "SPY Public · its exits", env: { VIBE_SYM: "SPY" }, rb: "vibe_spy_pub", off: "DISABLED_SPY_PUB" },
  { id: "qqq", name: "QQQ · its exits", env: { VIBE_SYM: "QQQ", VIBE_DIR: "vibe_qqq" }, rb: "vibe_qqq", off: "DISABLED_QQQ" },
];

if (process.argv[2] === "--part") { // one bot, in its own process (replay.js reads VIBE_SYM when it loads)
  const b = BOTS.find((x) => x.id === process.argv[3]), from = process.argv[4], out = process.argv[5];
  const R = require("./replay"), S = require("./settings");
  const rb = JSON.parse(fs.readFileSync(path.join(__dirname, "..", b.rb, "rulebook.json"), "utf8"));
  if (b.pop) for (const s of rb.setups) if (!s.id.startsWith("swing")) s.exit = JSON.parse(JSON.stringify(POP));
  const files = R.dayFiles({ from });
  const { trades } = R.runReplay({ rb, disabled: S[b.off] || {}, files, maxContracts: 1, maxOpen: 1 });
  fs.writeFileSync(out, JSON.stringify({ days: files.map((f) => f.day || path.basename(f.file).slice(5, 15)), t: trades.map((x) => ({ d: x.day, t: x.t, s: x.setup, r: x.ret, why: x.why })) }));
  process.exit(0);
}

(async () => {
  const out = process.argv[2] || "fullport_feed.json", from = process.argv[3] || "2026-12-16", start = +(process.argv[4] || 500);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fullport-"));
  await Promise.all(BOTS.map((b) => new Promise((ok, bad) => {
    const p = spawn(process.execPath, [__filename, "--part", b.id, from, path.join(tmp, b.id + ".json")], { stdio: "inherit", env: { ...process.env, ...b.env } });
    p.on("exit", (c) => (c === 0 ? ok() : bad(new Error(b.id + " failed"))));
  })));
  const usd = (v) => (v >= 1e6 ? "$" + (v / 1e6).toFixed(2) + "M" : "$" + Math.round(v).toLocaleString("en-US"));
  const pct = (v) => (v >= 0 ? "+" : "") + v.toFixed(1) + "%";
  const md = (d) => +d.slice(5, 7) + "/" + +d.slice(8, 10);
  const COL = { rh_now: ["#f47230", "2 3"], rh_pop: ["#257de0", ""], pub: ["#00b894", "10 5"], qqq: ["#6a4ce2", "6 2 2 2"] };
  const res = BOTS.map((b) => {
    const { days, t } = JSON.parse(fs.readFileSync(path.join(tmp, b.id + ".json"), "utf8"));
    const T = t.slice().sort((x, y) => (x.d + x.t < y.d + y.t ? -1 : 1));
    let bal = start, pk = start, dd = 0, ls = 0, mls = 0; const curve = [start], byDay = {};
    for (const x of T) { bal *= 1 + x.r / 100; pk = Math.max(pk, bal); dd = Math.min(dd, bal / pk - 1); ls = x.r < 0 ? ls + 1 : 0; mls = Math.max(mls, ls); curve.push(Math.round(bal)); byDay[x.d] = bal; }
    let prev = start, red = 0; for (const d of Object.keys(byDay).sort()) { if (byDay[d] < prev) red++; prev = byDay[d]; }
    return { b, days, T, bal, dd, mls, curve, red, flips: Math.log2(bal / start), won: T.filter((x) => x.r > 0).length };
  });
  const allDays = [...new Set(res.flatMap((r) => r.days))].sort(), last = allDays[allDays.length - 1];
  const today = res.flatMap((r) => r.T.filter((x) => x.d === last).map((x) => [r.b.name, x.t, x.s, pct(x.r), x.why]));
  const body = {
    title: "Full-port paper accounts (side by side)",
    day: last || from,
    updated: new Date().toISOString(),
    summary: allDays.length ? [
      ...res.map((r) => `${r.b.name}: $${start} -> ${usd(r.bal)} (${r.flips >= 0 ? "" : "-"}${Math.abs(r.flips).toFixed(1)} flips), ${r.T.length} trades, ${r.won} won, worst drop ${Math.round(r.dd * 100)}%.`),
      `Paper only, from ${md(from)}: each bot's own rules on the saved bars, whole account every trade. 11 flips = $1M. Fills at size are not modeled.`,
    ] : [`Starts ${md(from)}: no saved day yet.`],
    kpis: res.map((r) => ({ label: r.b.name, value: usd(r.bal), sub: `${r.flips.toFixed(1)} flips · drop ${Math.round(r.dd * 100)}% · ${r.T.length} trades` })),
    charts: [{ type: "line", log: true, title: `Full port from $${start}, since ${md(from)}`, note: "Each line is one paper account; one point per trade. Dashed gray = 11 flips.", x_label: "Trade number",
      series: res.map((r) => ({ name: r.b.name, color: COL[r.b.id][0], dash: COL[r.b.id][1], data: r.curve, end: r.bal })), ref: { y: start * 2048, label: "11 flips" } }],
    tables: [
      { title: `Each paper account since ${md(from)}`, cols: ["Account", "Balance", "Flips", "Trades", "Won", "Avg trade", "Worst drop", "Losses in a row", "Red days"],
        rows: res.map((r) => [r.b.name, usd(r.bal), r.flips.toFixed(1), String(r.T.length), r.T.length ? Math.round((100 * r.won) / r.T.length) + "%" : "-", r.T.length ? pct(r.T.reduce((s, x) => s + x.r, 0) / r.T.length) : "-", Math.round(r.dd * 100) + "%", String(r.mls), `${r.red} of ${Object.keys(r.T.reduce((o, x) => ((o[x.d] = 1), o), {})).length}`]) },
      { title: last ? `${md(last)}: every paper trade` : "Latest day", cols: ["Account", "Time", "Setup", "Result", "Why out"], rows: today },
    ],
  };
  fs.writeFileSync(out, JSON.stringify(body));
  console.log(body.summary.join("\n"));
})().catch((e) => { console.error(e); process.exit(1); });
