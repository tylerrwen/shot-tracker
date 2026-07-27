// Runs the vision unit tests in plain Node.
//
// The vision modules ship as ESM `.js` (for Metro/React Native), but this repo
// has no "type":"module", so Node treats bare `.js` as CommonJS. To test them we
// copy each source to a sibling `.mjs` (always ESM), import the test files that
// reference those copies, then clean the copies up.
import { copyFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const vis  = join(root, 'src', 'vision');
const tst  = join(vis, '__tests__');

const copies = [
  [join(vis, 'ballTracker.js'),    join(tst, 'ballTracker.mjs')],
  [join(vis, 'orangeDetector.js'), join(tst, 'orangeDetector.mjs')],
];

let failed = false;
try {
  for (const [src, dst] of copies) copyFileSync(src, dst);
  for (const t of ['tracker.manualtest.mjs', 'orange.manualtest.mjs']) {
    try {
      await import('file://' + join(tst, t));
    } catch (e) {
      failed = true;
      console.error(`\n${t} failed:`, e.message);
    }
  }
} finally {
  for (const [, dst] of copies) { try { rmSync(dst); } catch {} }
}
process.exit(failed ? 1 : 0);
