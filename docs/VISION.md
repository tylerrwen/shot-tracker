# On-device shot recognition

Shot make/miss detection runs **entirely on the phone** — a real computer-vision
pipeline, not a Claude API wrapper. The old Anthropic call is kept only as an
optional fallback toggle.

## How it works

Three small, decoupled pieces under `src/vision/`:

| File | Role | Runs on |
| --- | --- | --- |
| `orangeDetector.js` | Segments the orange ball in one frame → centroid + radius (normalized) | Camera thread (worklet) |
| `ballTracker.js` | Stateful trajectory model → decides make / miss from the ball's path through the rim | JS thread |
| `useShotDetector.js` | Glue: VisionCamera frame processor → detector → tracker → verdict | Both |

Pipeline per frame:

1. **VisionCamera** delivers a raw RGB frame to a frame-processor **worklet**.
2. `detectOrange()` samples a sparse grid, classifies each pixel in **HSV**
   (hue 8–42°, high saturation/value = basketball orange), and returns the
   ball's centroid + estimated radius as `{x, y, r}` in `[0,1]`.
3. The detection hops to the JS thread and feeds `tracker.update()`.
4. The tracker watches the ball's trajectory relative to the **calibrated rim
   box** and fires a `make` / `miss` verdict when the ball passes through (or
   caroms off) the rim. See the geometry logic in `ballTracker.js`.

All coordinates are normalized `[0,1]`, origin top-left, y down, so the rim box,
the ball centroid, and the on-screen overlay all line up.

### Make vs miss

- **Make** — ball crosses the rim's scoring plane, centered within the rim
  width, and continues clearly below it.
- **Miss (rim-out)** — reaches the rim plane but off-center.
- **Miss (bounce-out)** — descends to the rim then kicks back upward.

Ambiguous cases (e.g. air-balls that never reach the rim) are intentionally left
for the **Manual Override** buttons rather than logged as a guess.

## Calibration

Because a phone can be mounted anywhere, you tell the app where the rim is:

1. In Live Tracking tap **Calibrate rim** (or Start Training before calibrating).
2. **Tap the rim** on the camera preview, then **+ / –** to match its size.
3. **Done** — the rim box is saved (AsyncStorage) and reused next session.

Turn on **Show detection debug** to see the live orange dot the tracker is
following, which makes it obvious if the ball is being picked up and whether the
rim box is aimed right. Tune thresholds in `DEFAULT_ORANGE` (orangeDetector.js)
and `DEFAULT_OPTS` (ballTracker.js) if your lighting/ball color differs.

## Building & running

The frame processor needs native code, so this **cannot run in Expo Go** — build
a dev client:

```bash
npm install
npx expo prebuild            # generates native android/ios projects
npx expo run:android         # or: npx expo run:ios  (needs a real device/emulator)
```

Then `npx expo start --dev-client` for fast JS reloads.

> Note: real-time frame access requires a physical device or a camera-capable
> emulator; the simulator's fake camera won't produce a moving ball.

## Tests

The pure CV logic (segmentation + trajectory) is unit-tested in plain Node:

```bash
npm run test:vision
```

## Claude fallback (optional)

The **Use Claude fallback** toggle switches detection to periodic photo bursts
sent to the Anthropic API — useful to sanity-check or on devices where on-device
tracking struggles. It needs `EXPO_PUBLIC_ANTHROPIC_API_KEY` (see `.env.example`)
and a network connection. Off by default; on-device is the primary path.
