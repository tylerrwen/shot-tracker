// Ad-hoc trajectory test for the ball tracker. Run via scripts/run-vision-tests.
// (Copied to .mjs at test time so plain Node can import the ESM source.)
import { createTracker } from './ballTracker.mjs';

const rim = { x: 0.4, y: 0.4, w: 0.2, h: 0.08 }; // cx=0.5, scoreLine≈0.448, bottom=0.48

// Feed a list of {x,y} points spaced `dt` ms apart; return the first verdict.
function run(points, dt = 50) {
  const tracker = createTracker(rim);
  let t = 1000;
  let verdict = null;
  for (const p of points) {
    const v = tracker.update(p, t);
    if (v && !verdict) verdict = v;
    t += dt;
  }
  return verdict;
}

// Build a straight vertical descent from y0→y1 at fixed x.
function descent(x, y0, y1, n = 16) {
  const pts = [];
  for (let i = 0; i < n; i++) pts.push({ x, y: y0 + (y1 - y0) * (i / (n - 1)), r: 0.03 });
  return pts;
}

const cases = [
  ['clean make (centered swish)',      run(descent(0.5, 0.1, 0.9)),                       'make'],
  ['rim-out miss (off-center thru)',   run(descent(0.62, 0.1, 0.9)),                      'miss'],
  ['bounce-out miss (front rim)',      run([...descent(0.5, 0.1, 0.42, 8), ...descent(0.5, 0.42, 0.05, 8)]), 'miss'],
  ['non-shot (ball drifts across top)', run(Array.from({ length: 16 }, (_, i) => ({ x: 0.1 + 0.05 * i, y: 0.1, r: 0.03 }))), null],
];

let pass = 0;
for (const [name, verdict, expected] of cases) {
  const got = verdict ? verdict.result : null;
  const ok = got === expected;
  pass += ok ? 1 : 0;
  const conf = verdict ? ` (conf ${verdict.confidence})` : '';
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name} -> ${got}${conf}  [expected ${expected}]`);
}
console.log(`\ntracker: ${pass}/${cases.length} passed`);
if (pass !== cases.length) throw new Error('tracker tests failed');
