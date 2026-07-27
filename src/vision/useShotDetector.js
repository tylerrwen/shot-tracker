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
      handleDetectionJS(det);
    } catch (e) {
      // A single malformed frame must never crash the camera pipeline.
    }
  }, [enabled, handleDetectionJS, orangeOpts]);

  return frameProcessor;
}
