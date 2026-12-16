// After the close: save today's SPY 1-minute bars and every nearby 0DTE call/put's 1-minute bars from Public, in the same format as
// results/bars_<day>.json (the old Alpaca pull, which stopped when that account was deleted on Nov 23). Data only, no orders.
//   -> spy0dte/vibe/bars/bars_<day>.json   (the daily review and the parity test replay these)
// Strikes: every whole strike from the day's low - 3 to the high + 3, calls and puts. Option rows: [minute after 9:30, o, h, l, c, volume],
// traded minutes only (like the old pull and build_day.js).
const fs = require("fs");
const path = require("path");
const { PublicAPI, sleep } = require("../public");
const { coreT, osi } = require("../marks");

// BARS_SYM=QQQ VIBE_DIR=vibe_qqq (Dec 3): QQQ and its 0DTE contracts into spy0dte/vibe_qqq/bars (the QQQ bot's review)
const SYM = (process.env.BARS_SYM || "SPY").toUpperCase();
const OUT = SYM === "SPY" ? path.join(__dirname, "bars") : path.join(__dirname, "..", process.env.VIBE_DIR || "vibe_" + SYM.toLowerCase(), "bars");
const todOf = (t) => (((t % 86400) + 86400) % 86400) / 60 - 570;

function etDay(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: +p.hour * 60 + +p.minute };
}

async function pull(api, day) {
  const spyRaw = (await api.bars(SYM, "EQUITY")).filter((b) => String(b.timestamp).slice(0, 10) === day);
  const spy = spyRaw.filter((b) => { const i = todOf(coreT(b)); return i >= 0 && i < 390; })
    .map((b) => [String(b.timestamp), +b.open, +b.high, +b.low, +b.close, +b.volume || 0]);
  if (spy.length < 200) throw new Error(`only ${spy.length} SPY bars for ${day} (market closed, or run before the close?)`);
  const lo = Math.min(...spy.map((r) => r[3])), hi = Math.max(...spy.map((r) => r[2]));
  const opt = {};
  for (let K = Math.floor(lo) - 3; K <= Math.ceil(hi) + 3; K++) {
    for (const cp of ["C", "P"]) {
      const sym = osi(day, cp, K, null, SYM);
      let bars = [];
      for (let t = 0; t < 3; t++) { try { bars = await api.bars(sym, "OPTION"); break; } catch (e) { if (t === 2) throw e; await sleep(2000); } }
      const rows = bars.filter((b) => String(b.timestamp).slice(0, 10) === day && +b.volume > 0)
        .map((b) => [todOf(coreT(b)), +b.open, +b.high, +b.low, +b.close, +b.volume]).filter((r) => r[0] >= 0 && r[0] < 390);
      if (rows.length) opt[sym] = rows;
    }
  }
  // Dec 16 (user: Vix Fix of the actual VIX / VIX1D): their 1-minute bars too, same row format as spy. Never fails the pull.
  const idx = {};
  for (const k of ["VIX", "VIX1D"]) {
    try { idx[k.toLowerCase()] = (await api.bars(k, "INDEX")).filter((b) => String(b.timestamp).slice(0, 10) === day).map((b) => [String(b.timestamp), +b.open, +b.high, +b.low, +b.close]); }
    catch { idx[k.toLowerCase()] = []; }
  }
  return { day, feed: "public (pulled after the close by spy0dte/vibe/pull_bars.js)", spy, opt, ...idx };
}

async function main() {
  const { day, min } = etDay();
  const want = process.env.BARS_DAY || day;
  if (!process.env.FORCE && want === day && min < 16 * 60) { console.log(`It's ${Math.floor(min / 60)}:${String(min % 60).padStart(2, "0")} ET: before the close, nothing to pull.`); return; }
  const file = path.join(OUT, `bars_${want}.json`);
  if (fs.existsSync(file) && !process.env.FORCE) { console.log(`${file} already saved.`); return; }
  const api = new PublicAPI(process.env.PUBLIC_API_SECRET, { accountId: process.env.PUBLIC_ACCOUNT_ID || "" });
  await api.auth();
  const B = await pull(api, want);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(B));
  console.log(`saved ${file}: ${B.spy.length} SPY bars, ${Object.keys(B.opt).length} contracts`);
}

module.exports = { pull };
if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
