// ─────────────────────────────────────────────────────────────────────────────
// Ball trajectory tracker — the make/miss "brain".
//
// This module is deliberately framework-independent and side-effect free: it
// knows nothing about the camera, React, or worklets. You feed it the ball's
// position over time (as detected by the vision pipeline) plus where the rim is,
// and it decides make / miss from the geometry of the trajectory. That keeps the
// actual recognition logic testable in plain Node (see __tests__/).
//
// Coordinate system: everything is NORMALIZED to [0, 1] with the origin at the
// TOP-LEFT of the frame and y increasing DOWNWARD (image convention). The rim
// box and the ball centroids must be expressed in the same space for the
// geometry to line up.
// ─────────────────────────────────────────────────────────────────────────────

export const DEFAULT_OPTS = {
  historyMs:     1200,  // how much recent trajectory to keep reasoning over
  cooldownMs:    2500,  // quiet period after a verdict before we judge again
  minDescendVy:  0.20,  // min downward speed (frac of frame height / sec) to count as a real descent
  makeZoneFrac:  0.85,  // fraction of rim half-width that counts as a clean centered pass
  nearRimFrac:   1.30,  // how close (in rim widths) to the rim center still counts as "at the rim"
  minPoints:     4,     // need at least this many recent samples before judging
};

// Build the rim geometry (all normalized) from a { x, y, w, h } top-left box.
function rimGeometry(rim) {
  const left   = rim.x;
  const right  = rim.x + rim.w;
  const cx     = rim.x + rim.w / 2;
  const top    = rim.y;
  const bottom = rim.y + rim.h;
  // The "scoring plane": the horizontal line the ball must cross going downward
  // to have gone through the hoop. Sit it just below the rim's front lip.
  const scoreLine = rim.y + rim.h * 0.6;
  return { left, right, cx, top, bottom, scoreLine, w: rim.w, h: rim.h };
}

// Linear interpolation of the x where a segment (a→b) crosses a horizontal line.
function xAtLine(a, b, lineY) {
  const dy = b.y - a.y;
  if (dy === 0) return a.x;
  const t = (lineY - a.y) / dy;
  return a.x + t * (b.x - a.x);
}

// Create a stateful tracker. `rim` is a normalized { x, y, w, h } box.
export function createTracker(rim, opts = {}) {
  const o = { ...DEFAULT_OPTS, ...opts };
  let geom = rimGeometry(rim);
  let history = [];        // [{ x, y, t }]  most-recent last
  let cooldownUntil = 0;   // timestamp; no verdicts before this

  function setRim(nextRim) {
    geom = rimGeometry(nextRim);
  }

  function reset() {
    history = [];
    cooldownUntil = 0;
  }

  // Velocity (per second) between the two most recent samples.
  function latestVelocity() {
    if (history.length < 2) return { vx: 0, vy: 0 };
    const a = history[history.length - 2];
    const b = history[history.length - 1];
    const dt = (b.t - a.t) / 1000;
    if (dt <= 0) return { vx: 0, vy: 0 };
    return { vx: (b.x - a.x) / dt, vy: (b.y - a.y) / dt };
  }

  // Look for a clean downward crossing of the scoring plane within the recent
  // trajectory. Returns { xc } for the crossing x, or null.
  function findDownwardCrossing() {
    for (let i = 1; i < history.length; i++) {
      const a = history[i - 1];
      const b = history[i];
      // Crossing the scoreLine top→bottom (moving down through the plane).
      if (a.y <= geom.scoreLine && b.y > geom.scoreLine) {
        return { xc: xAtLine(a, b, geom.scoreLine), afterIdx: i };
      }
    }
    return null;
  }

  // The core step. Feed a detection ({ x, y, r } normalized) or null when the
  // ball wasn't found this frame, plus the current timestamp. Returns a verdict
  // object { result, confidence, crossingX } exactly once per made/missed shot,
  // otherwise null.
  function update(detection, now) {
    // Age out old samples regardless of whether we detected this frame.
    const cutoff = now - o.historyMs;
    history = history.filter(p => p.t >= cutoff);

    if (detection) {
      history.push({ x: detection.x, y: detection.y, t: now });
    }

    if (now < cooldownUntil) return null;
    if (history.length < o.minPoints) return null;

    const nearHalfWidth = geom.w * o.nearRimFrac;
    const makeHalf = (geom.w / 2) * o.makeZoneFrac;

    // ── 1. Did the ball pass down through the scoring plane? ──────────────────
    const crossing = findDownwardCrossing();
    if (crossing) {
      const withinRimBand = crossing.xc >= geom.left - nearHalfWidth &&
                            crossing.xc <= geom.right + nearHalfWidth;
      if (withinRimBand) {
        // Only judge once the ball has actually continued clearly BELOW the rim.
        // At the instant it touches the scoring plane we can't yet tell a swish
        // from a ball resting on / rattling the lip, so wait for more frames.
        const wentThrough = history
          .slice(crossing.afterIdx)
          .some(p => p.y > geom.bottom);
        if (!wentThrough) return null;

        const offset = Math.abs(crossing.xc - geom.cx);
        const centered = offset <= makeHalf;

        if (centered) {
          const verdict = {
            result: 'make',
            // Closer to dead-center → higher confidence.
            confidence: Math.round(75 + 20 * (1 - offset / (makeHalf || 1))),
            crossingX: crossing.xc,
          };
          cooldownUntil = now + o.cooldownMs;
          history = [];
          return verdict;
        }

        // Passed the rim plane but off-center → dropped in outside the net / rimmed out.
        const verdict = {
          result: 'miss',
          confidence: Math.round(60 + 15 * Math.min(1, offset / (geom.w || 1))),
          crossingX: crossing.xc,
        };
        cooldownUntil = now + o.cooldownMs;
        history = [];
        return verdict;
      }
    }

    // ── 2. Bounce-out miss: ball got to the rim then kicked back up ──────────
    // Find the deepest point the ball reached and check it was near the rim,
    // then look at whether the ball is now clearly moving back upward.
    const nearRim = history.some(p =>
      Math.abs(p.x - geom.cx) < nearHalfWidth &&
      p.y > geom.top - geom.w &&        // roughly at rim level, not far below
      p.y < geom.bottom + geom.w
    );
    if (nearRim) {
      const { vy } = latestVelocity();
      const cameDown = history.some((p, i) => i > 0 && p.y - history[i - 1].y > 0);
      // Now rising fast after having descended = a rejection off the rim/backboard.
      if (cameDown && vy < -o.minDescendVy) {
        const verdict = { result: 'miss', confidence: 65, crossingX: null };
        cooldownUntil = now + o.cooldownMs;
        history = [];
        return verdict;
      }
    }

    return null;
  }

  return { update, reset, setRim, get _history() { return history; } };
}
