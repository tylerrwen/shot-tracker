// Ad-hoc test for orange segmentation on a synthetic RGBA frame.
import { detectOrange, DEFAULT_ORANGE } from './orangeDetector.mjs';

const W = 160, H = 90;

// Paint an RGBA buffer: dark court background + one orange disc.
function frameWithBall(cx, cy, radius, ball = [230, 110, 30], bg = [20, 24, 30]) {
  const px = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const inBall = (x - cx) ** 2 + (y - cy) ** 2 <= radius * radius;
      const c = inBall ? ball : bg;
      px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2]; px[i + 3] = 255;
    }
  }
  return px;
}

function approx(a, b, tol) { return Math.abs(a - b) <= tol; }

let pass = 0, total = 0;
function check(name, cond, extra = '') {
  total++; if (cond) pass++;
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}  ${extra}`);
}

// 1. Ball is found at the right place.
const d = detectOrange(frameWithBall(100, 45, 15), W, H, DEFAULT_ORANGE);
check('detects ball', !!d);
if (d) {
  check('centroid x ~0.625', approx(d.x, 0.625, 0.04), `got ${d.x.toFixed(3)}`);
  check('centroid y ~0.5',   approx(d.y, 0.5, 0.04),   `got ${d.y.toFixed(3)}`);
  check('radius ~0.09',      approx(d.r, 0.094, 0.05), `got ${d.r.toFixed(3)}`);
}

// 2. Empty court → no false ball.
check('no ball on empty court', detectOrange(frameWithBall(0, 0, 0), W, H, DEFAULT_ORANGE) === null);

// 3. Blue jersey (not orange) → no ball.
check('ignores non-orange blob', detectOrange(frameWithBall(80, 45, 15, [40, 90, 220]), W, H, DEFAULT_ORANGE) === null);

console.log(`\norange: ${pass}/${total} passed`);
if (pass !== total) throw new Error('orange tests failed');
