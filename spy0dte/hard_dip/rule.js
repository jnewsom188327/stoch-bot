// HARD DIP rule, frozen Dec 22 (no tweaks until about 30 forward trades). Pure: bars up to minute i only.
// Calls: SPY dropped >= 6 x ATR(14, 1-min) inside 25 min, its low is at most 6 min old and within 0.8 ATR of a low 11-90 min
// earlier, SPY is still above VWAP, and the 1-OTM put did not make a new high this minute. Puts are the mirror image.
const RUN_ATR = 6, RUN_MIN = 25, MAX_AGE = 6, RETEST_ATR = 0.8, FIRST = 25, LAST = 359, COOL = 15;

const otmStrike = (side, c) => (side === "C" ? Math.floor(c) + 1 : Math.ceil(c) - 1);
const otherSide = (side) => (side === "C" ? "P" : "C");

// spy: { O,H,L,C,V } one value per minute 0..i (V = 0 on a missing minute). Everything but the other option's check.
function setup(spy, i, side) {
  const { H, L, C, V } = spy, up = side === "C";
  if (i < FIRST || i > LAST) return null;
  let k = i - RUN_MIN;
  for (let j = k; j <= i; j++) if (up ? L[j] <= L[k] : H[j] >= H[k]) k = j;
  let a = 0, n = 0;
  for (let j = Math.max(1, i - 13); j <= i; j++) { a += Math.max(H[j] - L[j], Math.abs(H[j] - C[j - 1]), Math.abs(L[j] - C[j - 1])); n++; }
  const atr = a / n || 0.01;
  const run = (up ? Math.max(...H.slice(i - RUN_MIN, k + 1)) - L[k] : H[k] - Math.min(...L.slice(i - RUN_MIN, k + 1))) / atr;
  if (run < RUN_ATR || i - k > MAX_AGE) return null;
  let retest = false;
  for (let j = Math.max(0, i - 90); j < k - 10; j++) if (Math.abs((up ? L[j] : H[j]) - (up ? L[k] : H[k])) <= atr * RETEST_ATR) { retest = true; break; }
  if (!retest) return null;
  let pv = 0, v = 0;
  for (let j = 0; j <= i; j++) { pv += ((H[j] + L[j] + C[j]) / 3) * V[j]; v += V[j]; }
  const vwap = v ? pv / v : C[i];
  if (!((up ? 1 : -1) * (C[i] - vwap) > 0)) return null;
  return { k, run, atr, vwap };
}
// otherH: the other side's 1-OTM contract highs per minute 0..i
const otherStalled = (otherH, k, i) => !!otherH && otherH[i] < Math.max(...otherH.slice(Math.max(0, k - 1), i));

module.exports = { setup, otherStalled, otmStrike, otherSide, FIRST, LAST, COOL };
