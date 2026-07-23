import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
  ScrollView,
  Platform,
} from 'react-native';
import { useState, useRef, useEffect } from 'react';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Accelerometer } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { useIsFocused } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing } from '../theme';
import { ZONES } from '../shots';
import { ANTHROPIC_API_KEY } from '../config';

// Detection is motion-gated: while a session runs we watch the phone's
// accelerometer and fire a capture burst the moment it registers real motion (a
// handled / bumped rig, a rebound landing near it, handheld use, etc.). A slow
// fallback poll still runs so a perfectly stationary mounted phone keeps catching
// shots — just less often. This replaces blind 2.5s polling and cuts the number
// of vision API calls dramatically.
const FALLBACK_INTERVAL = 9000;   // ms between safety-net scans when the rig is still
const MOTION_THRESHOLD  = 0.18;   // g deviation from rest (~1g) that counts as motion
const MOTION_COOLDOWN   = 3000;   // min ms between motion-triggered captures
const ACCEL_INTERVAL    = 200;    // accelerometer sample interval (ms)
const AUTO_DISMISS      = 6000;   // ms a detected-shot result card stays before scanning resumes

// Capture burst — the make/miss verdict is decided at the rim ~0.8–1.2s AFTER
// release, so the burst has to span the whole shot arc, not just the release.
// We grab NUM_FRAMES evenly spaced over ~FRAME_GAP each so the sequence reliably
// includes the ball reaching (or missing) the hoop.
const NUM_FRAMES   = 5;    // frames per burst
const FRAME_GAP    = 280;  // ms target gap between frames (real gap ≈ this + capture time)
const FRAME_QUALITY = 0.6; // JPEG quality — a touch higher so the ball is legible at the rim

// Only log a detection this confident. Lower-confidence bursts are dropped rather
// than recorded as a (likely wrong) make/miss, which keeps session stats clean.
const MIN_CONFIDENCE = 55;

const delay = ms => new Promise(r => setTimeout(r, ms));

function formatElapsed(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatDuration(ms) {
  const m = Math.floor(ms / 60000);
  return m < 1 ? '< 1 min' : `${m} min`;
}

// ── Result card ──────────────────────────────────────────────────────────────

function ResultCard({ result, onDismiss }) {
  const isMake  = result.result === 'make';
  const accent  = isMake ? colors.make : colors.miss;

  return (
    <View style={[rcStyles.card, { borderColor: accent + '55' }]}>
      <View style={rcStyles.topRow}>
        <View style={rcStyles.badge}>
          <Ionicons
            name={isMake ? 'checkmark-circle' : 'close-circle'}
            size={22}
            color={accent}
          />
          <Text style={[rcStyles.resultLabel, { color: accent }]}>
            {isMake ? 'Make' : 'Miss'}
          </Text>
          <Text style={rcStyles.confidence}>{result.confidence}% conf</Text>
        </View>
        <View style={rcStyles.scoreBox}>
          <Text style={[rcStyles.scoreNum, { color: accent }]}>{result.shot_score}</Text>
          <Text style={rcStyles.scoreLabel}>/ 100</Text>
        </View>
        <TouchableOpacity onPress={onDismiss} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Ionicons name="close" size={18} color={colors.textMuted} />
        </TouchableOpacity>
      </View>

      <Text style={rcStyles.summary}>{result.feedback_summary}</Text>

      {result.form_tips?.length > 0 && (
        <View style={rcStyles.tipsBox}>
          {result.form_tips.map((tip, i) => (
            <View key={i} style={rcStyles.tipRow}>
              <Ionicons name="bulb-outline" size={13} color={colors.accent} />
              <Text style={rcStyles.tipText}>{tip}</Text>
            </View>
          ))}
        </View>
      )}
    </View>
  );
}

const rcStyles = StyleSheet.create({
  card: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    borderWidth: 1,
    padding: spacing.md,
    marginBottom: spacing.sm,
    gap: spacing.sm,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  badge: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  resultLabel: {
    fontSize: 16,
    fontWeight: '700',
  },
  confidence: {
    fontSize: 11,
    color: colors.textMuted,
  },
  scoreBox: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 2,
  },
  scoreNum: {
    fontSize: 22,
    fontWeight: '700',
  },
  scoreLabel: {
    fontSize: 12,
    color: colors.textMuted,
  },
  summary: {
    fontSize: 13,
    color: colors.text,
    lineHeight: 18,
  },
  tipsBox: {
    gap: 5,
  },
  tipRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 6,
  },
  tipText: {
    flex: 1,
    fontSize: 12,
    color: colors.textMuted,
    lineHeight: 17,
  },
});

// ── Main screen ──────────────────────────────────────────────────────────────

export default function LiveTrackingScreen({ navigation }) {
  const cameraRef = useRef(null);
  const [permission, requestPermission] = useCameraPermissions();
  const isFocused = useIsFocused();

  const [shots,          setShots]          = useState([]);
  const [status,         setStatus]         = useState('idle');
  const [analysisResult, setAnalysisResult] = useState(null);
  const [selectedZone,   setSelectedZone]   = useState('Mid');
  const [sessionActive,  setSessionActive]  = useState(false);
  const [cameraReady,    setCameraReady]    = useState(false);
  const [errorNote,      setErrorNote]      = useState(null);
  const [motionArmed,    setMotionArmed]    = useState(false);
  const [hoopBox,        setHoopBox]        = useState(null); // last detected hoop, in frame %

  // Keep refs in sync so the async capture closures read live values
  const selectedZoneRef = useRef(selectedZone);
  selectedZoneRef.current = selectedZone;
  const sessionActiveRef = useRef(sessionActive);
  sessionActiveRef.current = sessionActive;
  const statusRef = useRef(status);
  statusRef.current = status;

  // Stable refs
  const startTime    = useRef(null);
  const isCapturing  = useRef(false);
  const dismissTimer = useRef(null);
  const doCapture    = useRef(null); // updated every render
  const lastCapture  = useRef(0);    // ms timestamp of last capture (motion cooldown)

  const makes = shots.filter(s => s.result === 'Make').length;
  const misses = shots.filter(s => s.result === 'Miss').length;
  const total  = shots.length;
  const pct    = total > 0 ? Math.round((makes / total) * 100) : 0;
  const pctColor = total === 0 ? colors.text : pct >= 50 ? colors.make : colors.miss;

  // ── Motion-gated detection ────────────────────────────────────────────────
  // Check once whether this device exposes an accelerometer (native only). If
  // not, we silently fall back to the safety-net poll below.
  useEffect(() => {
    // Web reports the accelerometer as "available" but throws when you actually
    // subscribe, so treat it as unavailable and lean on the fallback poll there.
    if (Platform.OS === 'web') return;
    let active = true;
    Accelerometer.isAvailableAsync()
      .then(ok => { if (active) setMotionArmed(ok); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  // Watch the accelerometer while a session is live and fire a capture the moment
  // it registers real motion, throttled by MOTION_COOLDOWN. Refs keep the gating
  // reads current so we don't re-subscribe on every status change.
  useEffect(() => {
    if (!motionArmed || !sessionActive || !isFocused || !cameraReady) return;
    // Guard the sensor wiring: if a platform lies about availability and throws
    // here, degrade to the fallback poll instead of crashing the screen.
    let sub;
    try {
      Accelerometer.setUpdateInterval(ACCEL_INTERVAL);
      sub = Accelerometer.addListener(({ x, y, z }) => {
        if (statusRef.current !== 'idle' || isCapturing.current) return;
        if (Date.now() - lastCapture.current < MOTION_COOLDOWN) return;
        const magnitude = Math.sqrt(x * x + y * y + z * z);
        if (Math.abs(magnitude - 1) > MOTION_THRESHOLD) doCapture.current?.();
      });
    } catch (err) {
      console.warn('Accelerometer unavailable, using fallback poll:', err);
      setMotionArmed(false);
      return;
    }
    return () => sub?.remove();
  }, [motionArmed, sessionActive, isFocused, cameraReady]);

  // Safety-net poll: while idle, schedule a fallback scan so a perfectly still
  // (mounted) phone still catches shots even when no motion is sensed. Returning
  // to 'idle' after each burst re-arms this timer.
  useEffect(() => {
    if (!sessionActive || !isFocused || !cameraReady || status !== 'idle') return;
    const t = setTimeout(() => { doCapture.current?.(); }, FALLBACK_INTERVAL);
    return () => clearTimeout(t);
  }, [sessionActive, isFocused, cameraReady, status]);

  // Stop speech / timers if we leave the screen
  useEffect(() => {
    if (!isFocused) {
      Speech.stop();
      clearTimeout(dismissTimer.current);
    }
  }, [isFocused]);

  // ── Capture sequence ───────────────────────────────────────────────────────

  async function captureAndAnalyze() {
    if (
      isCapturing.current ||
      !cameraRef.current ||
      !cameraReady ||
      !sessionActiveRef.current
    ) return;

    isCapturing.current = true;
    lastCapture.current = Date.now();
    if (startTime.current === null) startTime.current = Date.now();
    setStatus('capturing');

    try {
      // Burst across the full shot arc so the ball's rim interaction is captured.
      // skipProcessing + shutterSound:false keep each frame fast and silent so
      // the frames stay tightly spaced and the burst isn't a rattle of clicks.
      const frames = [];
      for (let i = 0; i < NUM_FRAMES; i++) {
        const shot = await cameraRef.current.takePictureAsync({
          base64: true,
          quality: FRAME_QUALITY,
          skipProcessing: true,
          shutterSound: false,
        });
        frames.push(shot.base64);
        if (i < NUM_FRAMES - 1) await delay(FRAME_GAP);
      }

      await analyzeFrames(frames);
    } catch (err) {
      console.error('Capture error:', err);
      setErrorNote('Camera error — retrying…');
      setStatus('idle');
      isCapturing.current = false;
    }
  }

  // Keep ref current every render so the detection loop can call it
  doCapture.current = captureAndAnalyze;

  // ── API call ───────────────────────────────────────────────────────────────

  async function analyzeFrames(frames) {
    setStatus('analyzing');
    try {
      // The frames are already captured, so a transient network/5xx blip would
      // otherwise throw away a real shot. Retry the request once before giving up.
      const body = JSON.stringify({
          model: 'claude-sonnet-4-6',
          max_tokens: 512,
          system:
            'You are a basketball shot analyst. You receive a sequence of chronological frames from a phone mounted to film a player, spanning a full shot attempt from release through the ball reaching the hoop. Track the ball across the frames and reason about its trajectory relative to the rim before deciding. You also locate the hoop in the frame. Return ONLY a JSON object with no other text.',
          messages: [
            {
              role: 'user',
              content: [
                ...frames.map(data => ({
                  type: 'image',
                  source: { type: 'base64', media_type: 'image/jpeg', data },
                })),
                {
                  type: 'text',
                  text:
                    `The ${frames.length} frames above are in chronological order, ~${Math.round(FRAME_GAP)}ms apart, covering one shot attempt.\n\n` +
                    'Step 1 — Locate the hoop. If a basketball hoop (rim/backboard/net) is visible in the frames, report its bounding box as "hoop_box" using PERCENTAGES of the frame: {"x","y","w","h"} where x,y is the top-left corner and w,h are the width/height, each 0-100. Tightly enclose the rim and net. If no hoop is visible, set "hoop_box" to null.\n\n' +
                    'Step 2 — Is this a shot? If the frames do NOT clearly show a basketball being released toward a hoop (e.g. dribbling, standing, walking, warmup, or an empty court), return {"shot_detected":false,"hoop_box":<box or null>} and nothing else.\n\n' +
                    'Step 3 — If it IS a shot, judge the outcome by the ball\'s path near the rim across the frames:\n' +
                    '• "make" — the ball passes downward through the rim/net.\n' +
                    '• "miss" — the ball caroms off the rim or backboard away from the basket, or is short/long (airball).\n' +
                    'If the frames do not actually show the ball reaching the rim (outcome not visible), set "result" to your best estimate but keep "confidence" low (below 50).\n\n' +
                    'Set "confidence" to how sure you are of the make/miss call given what the frames show. Base "shot_score" on release, arc, and follow-through form.\n\n' +
                    'Return ONLY {"shot_detected":true,"hoop_box":{"x":0-100,"y":0-100,"w":0-100,"h":0-100}|null,"result":"make"|"miss","confidence":0-100,"form_tips":["tip1","tip2"],"shot_score":0-100,"feedback_summary":"one sentence"}.',
                },
              ],
            },
          ],
        });

      let res;
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          res = await fetch('https://api.anthropic.com/v1/messages', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-api-key': ANTHROPIC_API_KEY,
              'anthropic-version': '2023-06-01',
            },
            body,
          });
          // Retry once on rate-limit / server errors; other statuses fall through.
          if (res.status !== 429 && res.status < 500) break;
        } catch (netErr) {
          if (attempt === 1) throw netErr; // out of retries
        }
        await delay(600);
      }

      if (!res.ok) throw new Error(`API ${res.status}`);

      const data  = await res.json();
      const text  = data.content?.[0]?.text ?? '';
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('No JSON in response');
      const parsed = JSON.parse(match[0]);

      setErrorNote(null);

      // Update the on-camera net outline from this burst. A valid box is four
      // in-range percentages; anything else clears the outline.
      const b = parsed.hoop_box;
      const inRange = n => typeof n === 'number' && n >= 0 && n <= 100;
      if (b && inRange(b.x) && inRange(b.y) && inRange(b.w) && inRange(b.h) && b.w > 0 && b.h > 0) {
        setHoopBox({ x: b.x, y: b.y, w: b.w, h: b.h });
      } else {
        setHoopBox(null);
      }

      // No shot in this burst — silently resume scanning.
      if (!parsed.shot_detected) {
        isCapturing.current = false;
        setStatus('idle');
        return;
      }

      // Shot detected but the model isn't sure enough of the make/miss call
      // (e.g. the ball's rim interaction wasn't clearly in frame). Drop it rather
      // than record a likely-wrong result — a wrong make/miss is worse than a miss.
      if (typeof parsed.confidence === 'number' && parsed.confidence < MIN_CONFIDENCE) {
        isCapturing.current = false;
        setStatus('idle');
        return;
      }

      const elapsed = formatElapsed(Date.now() - startTime.current);
      setShots(prev => [
        ...prev,
        {
          result:          parsed.result === 'make' ? 'Make' : 'Miss',
          zone:            selectedZoneRef.current,
          elapsed,
          confidence:      parsed.confidence,
          shotScore:       parsed.shot_score,
          formTips:        parsed.form_tips ?? [],
          feedbackSummary: parsed.feedback_summary ?? '',
        },
      ]);

      setAnalysisResult(parsed);
      setStatus('result');

      Speech.speak(parsed.feedback_summary ?? '', { rate: 0.9 });

      clearTimeout(dismissTimer.current);
      dismissTimer.current = setTimeout(() => {
        setStatus('idle');
        setAnalysisResult(null);
      }, AUTO_DISMISS);

    } catch (err) {
      console.error('Analysis error:', err);
      setErrorNote('Analysis failed — retrying…');
      setStatus('idle');
    } finally {
      isCapturing.current = false;
    }
  }

  // ── Actions ────────────────────────────────────────────────────────────────

  function startSession() {
    if (startTime.current === null) startTime.current = Date.now();
    setErrorNote(null);
    setSessionActive(true);
  }

  function pauseSession() {
    Speech.stop();
    clearTimeout(dismissTimer.current);
    setSessionActive(false);
    setStatus('idle');
    setAnalysisResult(null);
  }

  function recordManually(result) {
    if (startTime.current === null) startTime.current = Date.now();
    const elapsed = formatElapsed(Date.now() - startTime.current);
    setShots(prev => [...prev, { result, zone: selectedZone, elapsed }]);
  }

  function dismiss() {
    clearTimeout(dismissTimer.current);
    Speech.stop();
    setStatus('idle');
    setAnalysisResult(null);
  }

  function newSession() {
    clearTimeout(dismissTimer.current);
    Speech.stop();
    setShots([]);
    startTime.current   = null;
    isCapturing.current = false;
    setSessionActive(false);
    setStatus('idle');
    setAnalysisResult(null);
    setErrorNote(null);
    setHoopBox(null);
  }

  function endSession() {
    clearTimeout(dismissTimer.current);
    Speech.stop();
    setSessionActive(false);
    const durationMs = startTime.current ? Date.now() - startTime.current : 0;
    navigation.navigate('SessionSummary', {
      shots,
      makes,
      misses,
      accuracy: pct,
      duration: formatDuration(durationMs),
      startedAt: startTime.current ?? Date.now(),
    });
  }

  // ── Camera section ─────────────────────────────────────────────────────────

  function renderCameraArea() {
    if (!permission) {
      return (
        <View style={styles.cameraBox}>
          <ActivityIndicator color={colors.textMuted} />
        </View>
      );
    }

    if (!permission.granted) {
      return (
        <View style={styles.cameraBox}>
          <Ionicons name="videocam-outline" size={36} color={colors.textMuted} />
          <Text style={styles.cameraLabel}>Camera access required</Text>
          <Text style={styles.cameraSub}>Auto shot tracking needs your camera</Text>
          <TouchableOpacity style={styles.grantBtn} onPress={requestPermission}>
            <Text style={styles.grantBtnText}>Grant Access</Text>
          </TouchableOpacity>
        </View>
      );
    }

    return (
      <View style={styles.cameraBox}>
        <CameraView
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          facing="back"
          onCameraReady={() => setCameraReady(true)}
        />
        {/* Outline the detected net (positioned by frame percentages) */}
        {hoopBox && (
          <View
            style={[
              styles.netOutline,
              {
                left:   `${hoopBox.x}%`,
                top:    `${hoopBox.y}%`,
                width:  `${hoopBox.w}%`,
                height: `${hoopBox.h}%`,
              },
            ]}
          >
            <Text style={styles.netLabel}>Net</Text>
          </View>
        )}
        {/* Overlay while a burst is in flight */}
        {(status === 'capturing' || status === 'analyzing') && (
          <View style={styles.cameraOverlay}>
            <ActivityIndicator
              color={status === 'analyzing' ? colors.accent : '#fff'}
              size="small"
            />
            <Text style={[
              styles.cameraOverlayText,
              status === 'analyzing' && { color: colors.accent },
            ]}>
              {status === 'capturing' ? 'Capturing...' : 'Analyzing...'}
            </Text>
          </View>
        )}
        {/* Scanning / paused badge */}
        {status === 'idle' && (
          <View style={styles.watchingBadge}>
            <View style={[
              styles.watchingDot,
              { backgroundColor: sessionActive ? colors.make : colors.textMuted },
            ]} />
            <Text style={styles.watchingText}>
              {sessionActive
                ? (motionArmed ? 'Motion-armed · watching' : 'Watching for shots')
                : 'Paused'}
            </Text>
          </View>
        )}
      </View>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  const liveDotColor = !sessionActive ? colors.textMuted : status === 'idle' ? '#EF4444' : colors.accent;
  const liveLabel    = !sessionActive ? 'READY' : status === 'idle' ? 'LIVE' : status.toUpperCase();

  return (
    <SafeAreaView style={styles.container}>
      {/* Header */}
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Live Tracking</Text>
        <View style={styles.headerRight}>
          {total > 0 && (
            <TouchableOpacity onPress={newSession} style={styles.newBtn}>
              <Text style={styles.newBtnText}>New Session</Text>
            </TouchableOpacity>
          )}
          <View style={styles.liveBadge}>
            <View style={[styles.liveDot, { backgroundColor: liveDotColor }]} />
            <Text style={styles.liveText}>{liveLabel}</Text>
          </View>
        </View>
      </View>

      {/* Camera */}
      <View style={styles.cameraPad}>
        {renderCameraArea()}
      </View>

      {/* Scrollable body */}
      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Stats */}
        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={[styles.statValue, { color: colors.make }]}>{makes}</Text>
            <Text style={styles.statLabel}>Makes</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={[styles.statValue, { color: pctColor }]}>
              {total > 0 ? `${pct}%` : '—'}
            </Text>
            <Text style={styles.statLabel}>Accuracy</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={[styles.statValue, { color: colors.miss }]}>{misses}</Text>
            <Text style={styles.statLabel}>Misses</Text>
          </View>
        </View>

        {/* Result card */}
        {status === 'result' && analysisResult && (
          <ResultCard result={analysisResult} onDismiss={dismiss} />
        )}

        {/* Status line */}
        <Text style={styles.statusLine}>
          {errorNote
            ? errorNote
            : status === 'capturing'
            ? 'Shot detected — capturing frames…'
            : status === 'analyzing'
            ? 'Checking frames with AI…'
            : status === 'result'
            ? 'Logged — resuming scan'
            : sessionActive
            ? (total === 0 ? 'Scanning for shots…' : `${total} shot${total === 1 ? '' : 's'} tracked · scanning`)
            : (total === 0 ? 'Mount your phone, then Start Training' : `${total} shot${total === 1 ? '' : 's'} tracked · paused`)}
        </Text>

        {/* Start / Pause detection */}
        {!sessionActive ? (
          <TouchableOpacity
            style={[styles.sessionBtn, styles.startBtn, !permission?.granted && styles.sessionBtnDisabled]}
            onPress={startSession}
            disabled={!permission?.granted}
            activeOpacity={0.8}
          >
            <Ionicons name="play" size={18} color="#000" />
            <Text style={styles.startBtnText}>Start Training</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity
            style={[styles.sessionBtn, styles.pauseBtn]}
            onPress={pauseSession}
            activeOpacity={0.8}
          >
            <Ionicons name="pause" size={18} color={colors.accent} />
            <Text style={styles.pauseBtnText}>Pause Detection</Text>
          </TouchableOpacity>
        )}

        {/* Shooting zone — applied to every shot (auto + manual) */}
        <Text style={styles.manualLabel}>Shooting Zone</Text>
        <View style={styles.zoneRow}>
          {ZONES.map(zone => {
            const active = zone === selectedZone;
            return (
              <TouchableOpacity
                key={zone}
                style={[styles.zoneChip, active && styles.zoneChipActive]}
                onPress={() => setSelectedZone(zone)}
                activeOpacity={0.75}
              >
                <Text style={[styles.zoneChipText, active && styles.zoneChipTextActive]}>
                  {zone}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Manual override */}
        <Text style={styles.manualLabel}>Manual Override</Text>
        <View style={styles.buttonRow}>
          <TouchableOpacity
            style={[styles.shotBtn, styles.makeBtn]}
            onPress={() => recordManually('Make')}
            activeOpacity={0.75}
          >
            <Ionicons name="checkmark" size={22} color="#fff" />
            <Text style={styles.shotBtnText}>Make</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.shotBtn, styles.missBtn]}
            onPress={() => recordManually('Miss')}
            activeOpacity={0.75}
          >
            <Ionicons name="close" size={22} color="#fff" />
            <Text style={styles.shotBtnText}>Miss</Text>
          </TouchableOpacity>
        </View>

        {/* End session */}
        <TouchableOpacity
          style={[styles.endBtn, total === 0 && styles.endBtnDisabled]}
          onPress={endSession}
          disabled={total === 0}
          activeOpacity={0.7}
        >
          <Text style={[styles.endBtnText, total === 0 && styles.endBtnTextDisabled]}>
            End Session
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
  },
  headerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  newBtn: {
    paddingHorizontal: 10,
    paddingVertical: 5,
  },
  newBtnText: {
    fontSize: 13,
    color: colors.textMuted,
    fontWeight: '500',
  },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.surface,
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 20,
  },
  liveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  liveText: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.text,
    letterSpacing: 1,
  },
  cameraPad: {
    paddingHorizontal: spacing.lg,
    paddingBottom: spacing.sm,
  },
  cameraBox: {
    width: '100%',
    aspectRatio: 16 / 9,
    backgroundColor: colors.surface,
    borderRadius: 14,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  cameraLabel: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '600',
  },
  cameraSub: {
    color: colors.textMuted,
    fontSize: 12,
    opacity: 0.7,
  },
  grantBtn: {
    marginTop: 4,
    backgroundColor: colors.accent,
    paddingHorizontal: 20,
    paddingVertical: 8,
    borderRadius: 8,
  },
  grantBtnText: {
    color: '#000',
    fontWeight: '700',
    fontSize: 13,
  },
  netOutline: {
    position: 'absolute',
    pointerEvents: 'none',
    borderWidth: 2,
    borderColor: colors.accent,
    borderRadius: 6,
    backgroundColor: colors.accent + '1A',
  },
  netLabel: {
    position: 'absolute',
    top: -16,
    left: -1,
    fontSize: 10,
    fontWeight: '700',
    color: '#000',
    backgroundColor: colors.accent,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
    overflow: 'hidden',
  },
  cameraOverlay: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  cameraOverlayText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  watchingBadge: {
    position: 'absolute',
    bottom: 10,
    left: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: 'rgba(0,0,0,0.5)',
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 12,
  },
  watchingDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  watchingText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '500',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: spacing.lg,
    paddingBottom: 32,
    gap: spacing.sm,
  },
  statsRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
  },
  statDivider: {
    width: 1,
    backgroundColor: colors.border,
    marginVertical: 4,
  },
  statValue: {
    fontSize: 30,
    fontWeight: '700',
  },
  statLabel: {
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 2,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  statusLine: {
    textAlign: 'center',
    color: colors.textMuted,
    fontSize: 12,
  },
  sessionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: spacing.md,
    borderRadius: 12,
  },
  sessionBtnDisabled: {
    opacity: 0.4,
  },
  startBtn: {
    backgroundColor: colors.accent,
  },
  startBtnText: {
    color: '#000',
    fontWeight: '700',
    fontSize: 15,
  },
  pauseBtn: {
    borderWidth: 1,
    borderColor: colors.accent,
    backgroundColor: colors.accent + '14',
  },
  pauseBtnText: {
    color: colors.accent,
    fontWeight: '700',
    fontSize: 15,
  },
  manualLabel: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '600',
    letterSpacing: 0.8,
    textTransform: 'uppercase',
    marginTop: spacing.xs,
  },
  zoneRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  zoneChip: {
    flexGrow: 1,
    flexBasis: '30%',
    alignItems: 'center',
    paddingVertical: spacing.sm + 2,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
  zoneChipActive: {
    borderColor: colors.accent,
    backgroundColor: colors.accent + '1F',
  },
  zoneChipText: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textMuted,
  },
  zoneChipTextActive: {
    color: colors.accent,
  },
  buttonRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  shotBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: spacing.md,
    borderRadius: 12,
  },
  makeBtn: {
    backgroundColor: '#166534',
    borderWidth: 1,
    borderColor: colors.make,
  },
  missBtn: {
    backgroundColor: '#7f1d1d',
    borderWidth: 1,
    borderColor: colors.miss,
  },
  shotBtnText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 15,
  },
  endBtn: {
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 12,
    paddingVertical: spacing.md,
    alignItems: 'center',
    marginTop: spacing.xs,
  },
  endBtnDisabled: {
    borderColor: colors.border,
  },
  endBtnText: {
    color: colors.accent,
    fontWeight: '600',
    fontSize: 15,
  },
  endBtnTextDisabled: {
    color: colors.textMuted,
  },
});
