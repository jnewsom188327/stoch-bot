#!/usr/bin/env node
// Rebuilds the Edge Stress Test data files (marks.json, itm.json, swing.json) for every saved day, from the repo's own price files.
// Why: the nightly refresh used to read the published files back, and they outgrew what a run can load (itm.json is ~21 MB).
// Building from the bars in the repo needs no read-back, so the files can be published straight from disk.
// Usage: node spy0dte/est_rebuild.js [outDir=est_out] [fromDay=2026-11-03]
// Reads results/bars_<day>.json (older days) and spy0dte/vibe/bars/bars_<day>.json (the bot's saved days; results/ wins if both exist).
// Uses build_day.js (here) and shadow_src/itm.js + swing.js UNCHANGED (copied to a temp folder, because they expect build_day.js beside them).
// Nothing in the live bot reads these files; it only writes outDir.
const fs = require("fs"), path = require("path"), os = require("os"), { execFileSync } = require("child_process");
const root = path.join(__dirname, "..");
const out = path.resolve(process.argv[2] || "est_out"), from = process.argv[3] || "2026-11-03";
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "est-"));
for (const f of [["build_day.js", "build_day.js"], ["shadow_src/itm.js", "itm.js"], ["shadow_src/swing.js", "swing.js"]]) fs.copyFileSync(path.join(__dirname, f[0]), path.join(tmp, f[1]));
const days = new Map(); // day -> bars file
for (const dir of [path.join(__dirname, "vibe/bars"), path.join(root, "results")]) {
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) { const m = f.match(/^bars_(\d{4}-\d{2}-\d{2})\.json$/); if (m && m[1] >= from) days.set(m[1], path.join(dir, f)); }
}
fs.mkdirSync(out, { recursive: true });
const run = (script, bars, dest) => execFileSync("node", [path.join(tmp, script), bars, dest], { stdio: ["ignore", "pipe", "inherit"] });
const marks = [], itm = {}, swing = [];
for (const day of [...days.keys()].sort()) {
  const b = days.get(day), j = (n) => path.join(tmp, n + "_" + day + ".json");
  run("build_day.js", b, j("m")); run("itm.js", b, j("i")); run("swing.js", b, j("s"));
  marks.push(...JSON.parse(fs.readFileSync(j("m")))); Object.assign(itm, JSON.parse(fs.readFileSync(j("i")))); swing.push(...JSON.parse(fs.readFileSync(j("s"))));
}
fs.writeFileSync(path.join(out, "marks.json"), JSON.stringify(marks));
fs.writeFileSync(path.join(out, "itm.json"), JSON.stringify(itm));
fs.writeFileSync(path.join(out, "swing.json"), JSON.stringify(swing));
fs.rmSync(tmp, { recursive: true, force: true });
const miss = marks.filter((m) => !((m.d + "|" + m.t + "|" + m.k + "|" + (m.src || "") + "|" + m.s) in itm)).length;
console.log(`days ${days.size} (${[...days.keys()].sort()[0]} to ${[...days.keys()].sort().pop()}) · marks ${marks.length} · itm keys ${Object.keys(itm).length} · swing ${swing.length} · marks without itm ${miss} -> ${out}`);
