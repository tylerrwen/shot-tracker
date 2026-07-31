// ─────────────────────────────────────────────────────────────────────────────
// useShotDetector — glue between VisionCamera and the CV brain.
//
// Wires a frame-processor worklet (runs on the camera thread, at frame rate) to
// the pure `detectOrange` segmentation and the stateful `createTracker`. Each
// frame: find the ball in the worklet, hop to the JS thread, feed the tracker,
// and surface any make/miss verdict. No network, no Claude — all on-device.
// ─────────────────────────────────────────────────────────────────────────────
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useFrameProcessor } from 'react-native-vision-camera';
import { Worklets } from 'react-native-worklets-core';
import { createTracker } from './ballTracker';
import { detectOrange, DEFAULT_ORANGE } from './orangeDetector';

// Map a detection from raw sensor-buffer space into UPRIGHT PREVIEW space.
//
// VisionCamera hands the frame processor the buffer in the *sensor's* orientation,
// which for a phone held portrait is usually landscape (e.g. 1920×1080). But the
// rim box is calibrated in preview/screen space (what the user taps) and the debug
// overlay draws there too. `frame.orientation` says how the buffer is rotated
// relative to that upright preview; we counter-rotate the centroid so the tracker,
// the rim box, and the overlay all share ONE coordinate space. Without this the
// tracker compares the ball against the rim in a 90°-rotated frame and every
// verdict is garbage — even though the synthetic unit tests (same space) pass.
//
// Coords are normalized [0,1], origin top-left, y down. Each axis is independently
// normalized, so swapping x/y correctly aligns the ranges regardless of pixel
// aspect ratio. `mirrored` flips x for selfie cameras (back camera → false).
//
// NOTE: the CW/CCW handedness of the two landscape cases depends on sensor
// mounting. Confirm on device with "Show detection debug": the dot must track the
// ball along the axis it visually moves. If a landscape hold tracks the wrong way,
// swap the 'landscape-left' / 'landscape-right' branches.
function orientDetection(det, orientation, mirrored) {
  'worklet';
  let x, y;
  switch (orientation) {
    case 'landscape-left':       x = det.y;     y = 1 - det.x; break;
    case 'portrait-upside-down': x = 1 - det.x; y = 1 - det.y; break;
    case 'landscape-right':      x = 1 - det.y; y = det.x;     break;
    case 'portrait':
    default:                     x = det.x;     y = det.y;     break;
  }
  if (mirrored) x = 1 - x;
  return { x, y, r: det.r, count: det.count };
}

export function useShotDetector({ rimBox, enabled, onVerdict, onDetection, orangeOpts = DEFAULT_ORANGE }) {
  const trackerRef  = useRef(null);
  const onVerdictRef = useRef(onVerdict);
  const onDetectRef  = useRef(onDetection);
  onVerdictRef.current = onVerdict;
  onDetectRef.current  = onDetection;

  // The tracker is stateful and lives on the JS thread. Create it once a rim has
  // been calibrated; keep its rim in sync afterwards without rebuilding history.
  useEffect(() => {
    if (!rimBox) return;
    if (!trackerRef.current) trackerRef.current = createTracker(rimBox);
    else trackerRef.current.setRim(rimBox);
  }, [rimBox]);

  // JS-thread handler: called from the worklet with the ball detection (or null).
  const handleDetection = useCallback((detection) => {
    onDetectRef.current?.(detection); // feed the debug overlay
    const tracker = trackerRef.current;
    if (!tracker) return;
    const verdict = tracker.update(detection, Date.now());
    if (verdict) onVerdictRef.current?.(verdict);
  }, []);

  // Marshal the JS handler so the worklet can invoke it across threads.
  const handleDetectionJS = useMemo(
    () => Worklets.createRunOnJS(handleDetection),
    [handleDetection],
  );

  const frameProcessor = useFrameProcessor((frame) => {
    'worklet';
    if (!enabled) return;
    try {
      const buffer = frame.toArrayBuffer();
      const data = new Uint8Array(buffer);
      // Bytes per pixel: RGBA→4, RGB→3. Derive it from the buffer so we work on
      // whatever layout the device hands us.
      const bpp = Math.max(3, Math.round(buffer.byteLength / (frame.width * frame.height)));
      const det = detectOrange(data, frame.width, frame.height, {
        minHue: orangeOpts.minHue,
        maxHue: orangeOpts.maxHue,
        minSat: orangeOpts.minSat,
        minVal: orangeOpts.minVal,
        sampleCols: orangeOpts.sampleCols,
        minPixels: orangeOpts.minPixels,
        maxFillFrac: orangeOpts.maxFillFrac,
        bytesPerPixel: bpp,
      });
      // Rotate the sensor-space centroid into upright preview space before it
      // reaches the tracker/overlay, which both reason in rim-box space.
      handleDetectionJS(det ? orientDetection(det, frame.orientation, frame.isMirrored) : null);
    } catch (e) {
      // A single malformed frame must never crash the camera pipeline.
    }
  }, [enabled, handleDetectionJS, orangeOpts]);

  return frameProcessor;
}
