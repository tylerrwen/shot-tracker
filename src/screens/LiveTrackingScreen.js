import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
  ScrollView,
  Pressable,
  Switch,
} from 'react-native';
import { useState, useRef, useEffect, useCallback } from 'react';
import {
  Camera,
  useCameraDevice,
  useCameraPermission,
} from 'react-native-vision-camera';
import * as Speech from 'expo-speech';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useIsFocused } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing } from '../theme';
import { ZONES } from '../shots';
import { ANTHROPIC_API_KEY } from '../config';
import { useShotDetector } from '../vision/useShotDetector';
import { DEFAULT_ORANGE } from '../vision/orangeDetector';

// ── Detection is now ON-DEVICE by default ────────────────────────────────────
// A VisionCamera frame processor segments the orange ball every frame and a
// trajectory tracker (src/vision/) decides make/miss from its path through the
// rim you calibrate — no network, no Claude. The Anthropic path is kept only as
// an optional fallback you can flip on.
const AUTO_DISMISS = 5000; // ms a result card stays before scanning resumes

// Claude fallback burst (only used when the engine toggle is set to "Claude").
const CLAUDE_POLL_INTERVAL = 6000; // ms between fallback bursts
const NUM_FRAMES   = 5;
const FRAME_GAP    = 280;
const MIN_CONFIDENCE = 55;

// Default rim box (normalized, top-left origin) used before the user calibrates.
const DEFAULT_RIM = { x: 0.5 - 0.14, y: 0.34, w: 0.28, h: 0.1 };

const STORE_RIM    = 'st.rimBox';
const STORE_ENGINE = 'st.engine';

const delay = ms => new Promise(r => setTimeout(r, ms));

function formatElapsed(ms) {
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function formatDuration(ms) {
  const m = Math.floor(ms / 60000);
  return m < 1 ? '< 1 min' : `${m} min`;
}

const clamp01 = n => Math.max(0, Math.min(1, n));

// ── Result card ──────────────────────────────────────────────────────────────

function ResultCard({ result, onDismiss }) {
  const isMake = result.result === 'make';
  const accent = isMake ? colors.make : colors.miss;
  const hasScore = typeof result.shot_score === 'number';
  const tips = result.form_tips ?? [];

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
        {hasScore && (
          <View style={rcStyles.scoreBox}>
            <Text style={[rcStyles.scoreNum, { color: accent }]}>{result.shot_score}</Text>
            <Text style={rcStyles.scoreLabel}>/ 100</Text>
          </View>
        )}
        <TouchableOpacity onPress={onDismiss} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Ionicons name="close" size={18} color={colors.textMuted} />
        </TouchableOpacity>
      </View>

      {!!result.feedback_summary && (
        <Text style={rcStyles.summary}>{result.feedback_summary}</Text>
      )}

      {tips.length > 0 && (
        <View style={rcStyles.tipsBox}>
          {tips.map((tip, i) => (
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
  topRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  badge: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  resultLabel: { fontSize: 16, fontWeight: '700' },
  confidence: { fontSize: 11, color: colors.textMuted },
  scoreBox: { flexDirection: 'row', alignItems: 'baseline', gap: 2 },
  scoreNum: { fontSize: 22, fontWeight: '700' },
  scoreLabel: { fontSize: 12, color: colors.textMuted },
  summary: { fontSize: 13, color: colors.text, lineHeight: 18 },
  tipsBox: { gap: 5 },
  tipRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
  tipText: { flex: 1, fontSize: 12, color: colors.textMuted, lineHeight: 17 },
});

// ── Main screen ──────────────────────────────────────────────────────────────

export default function LiveTrackingScreen({ navigation }) {
  const cameraRef = useRef(null);
  const device = useCameraDevice('back');
  const { hasPermission, requestPermission } = useCameraPermission();
  const isFocused = useIsFocused();

  const [shots,          setShots]          = useState([]);
  const [status,         setStatus]         = useState('idle');
  const [analysisResult, setAnalysisResult] = useState(null);
  const [selectedZone,   setSelectedZone]   = useState('Mid');
  const [sessionActive,  setSessionActive]  = useState(false);
  const [errorNote,      setErrorNote]      = useState(null);

  const [engine,      setEngine]      = useState('onDevice'); // 'onDevice' | 'claude'
  const [rimBox,      setRimBox]      = useState(null);       // normalized, or null until calibrated
  const [calibrating, setCalibrating] = useState(false);
  const [showDebug,   setShowDebug]   = useState(false);
  const [ballDot,     setBallDot]     = useState(null);       // last detection (debug overlay)
  const [camSize,     setCamSize]     = useState({ w: 1, h: 1 }); // camera view px, for tap→normalized

  // Refs mirroring live state for async / worklet closures
  const selectedZoneRef = useRef(selectedZone); selectedZoneRef.current = selectedZone;
  const sessionActiveRef = useRef(sessionActive); sessionActiveRef.current = sessionActive;
  const showDebugRef = useRef(showDebug); showDebugRef.current = showDebug;

  const startTime    = useRef(null);
  const isCapturing  = useRef(false);
  const dismissTimer = useRef(null);
  const lastDetPaint = useRef(0);

  const makes = shots.filter(s => s.result === 'Make').length;
  const misses = shots.filter(s => s.result === 'Miss').length;
  const total  = shots.length;
  const pct    = total > 0 ? Math.round((makes / total) * 100) : 0;
  const pctColor = total === 0 ? colors.text : pct >= 50 ? colors.make : colors.miss;

  // ── Persisted settings ─────────────────────────────────────────────────────
  useEffect(() => {
    (async () => {
      try {
        const [savedRim, savedEngine] = await Promise.all([
          AsyncStorage.getItem(STORE_RIM),
          AsyncStorage.getItem(STORE_ENGINE),
        ]);
        if (savedRim) setRimBox(JSON.parse(savedRim));
        if (savedEngine === 'claude' || savedEngine === 'onDevice') setEngine(savedEngine);
      } catch {}
    })();
  }, []);

  // ── On-device detection ─────────────────────────────────────────────────────

  const logShot = useCallback((result, extra = {}) => {
    if (startTime.current === null) startTime.current = Date.now();
    const elapsed = formatElapsed(Date.now() - startTime.current);
    setShots(prev => [
      ...prev,
      { result, zone: selectedZoneRef.current, elapsed, ...extra },
    ]);
  }, []);

  // Called (throttled) with every ball detection for the debug overlay only.
  const onDetection = useCallback((det) => {
    if (!showDebugRef.current) return;
    const now = Date.now();
    if (now - lastDetPaint.current < 120) return; // ~8 fps repaint cap
    lastDetPaint.current = now;
    setBallDot(det ? { x: det.x, y: det.y } : null);
  }, []);

  // Called exactly once per made/missed shot by the tracker.
  const onVerdict = useCallback((v) => {
    if (!sessionActiveRef.current) return;
    const label = v.result === 'make' ? 'Make' : 'Miss';
    const summary = `${label} from ${selectedZoneRef.current}.`;
    logShot(label, { confidence: v.confidence, feedbackSummary: summary });

    setAnalysisResult({
      result: v.result,
      confidence: v.confidence,
      shot_score: null,
      form_tips: [],
      feedback_summary: summary,
    });
    setStatus('result');
    Speech.speak(label, { rate: 0.95 });

    clearTimeout(dismissTimer.current);
    dismissTimer.current = setTimeout(() => {
      setStatus('idle');
      setAnalysisResult(null);
    }, AUTO_DISMISS);
  }, [logShot]);

  const detectionEnabled =
    engine === 'onDevice' && sessionActive && isFocused && !!rimBox && !calibrating;

  const frameProcessor = useShotDetector({
    rimBox,
    enabled: detectionEnabled,
    onVerdict,
    onDetection,
    orangeOpts: DEFAULT_ORANGE,
  });

  // ── Claude fallback burst (only when engine === 'claude') ───────────────────
  useEffect(() => {
    if (engine !== 'claude' || !sessionActive || !isFocused) return;
    const id = setInterval(() => { claudeCapture(); }, CLAUDE_POLL_INTERVAL);
    return () => clearInterval(id);
  }, [engine, sessionActive, isFocused]);

  async function claudeCapture() {
    if (isCapturing.current || !cameraRef.current || !sessionActiveRef.current) return;
    isCapturing.current = true;
    if (startTime.current === null) startTime.current = Date.now();
    setStatus('capturing');
    try {
      const frames = [];
      for (let i = 0; i < NUM_FRAMES; i++) {
        const photo = await cameraRef.current.takePhoto({ enableShutterSound: false });
        const uri = photo.path.startsWith('file://') ? photo.path : 'file://' + photo.path;
        const b64 = await FileSystem.readAsStringAsync(uri, {
          encoding: FileSystem.EncodingType.Base64,
        });
        frames.push(b64);
        try { await FileSystem.deleteAsync(uri, { idempotent: true }); } catch {}
        if (i < NUM_FRAMES - 1) await delay(FRAME_GAP);
      }
      await analyzeClaudeFrames(frames);
    } catch (err) {
      console.error('Claude capture error:', err);
      setErrorNote('Camera error — retrying…');
      setStatus('idle');
    } finally {
      isCapturing.current = false;
    }
  }

  async function analyzeClaudeFrames(frames) {
    setStatus('analyzing');
    try {
      const body = JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 512,
        system:
          'You are a basketball shot analyst. You receive a sequence of chronological frames spanning a shot attempt from release through the ball reaching the hoop. Track the ball across the frames and reason about its trajectory relative to the rim before deciding. Return ONLY a JSON object with no other text.',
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
                  'If the frames do NOT clearly show a basketball shot, return {"shot_detected":false} and nothing else.\n\n' +
                  'If it IS a shot, judge make/miss by the ball\'s path near the rim. Return ONLY {"shot_detected":true,"result":"make"|"miss","confidence":0-100,"form_tips":["tip1","tip2"],"shot_score":0-100,"feedback_summary":"one sentence"}.',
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
          if (res.status !== 429 && res.status < 500) break;
        } catch (netErr) {
          if (attempt === 1) throw netErr;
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

      if (!parsed.shot_detected) { setStatus('idle'); return; }
      if (typeof parsed.confidence === 'number' && parsed.confidence < MIN_CONFIDENCE) {
        setStatus('idle');
        return;
      }

      logShot(parsed.result === 'make' ? 'Make' : 'Miss', {
        confidence: parsed.confidence,
        shotScore: parsed.shot_score,
        formTips: parsed.form_tips ?? [],
        feedbackSummary: parsed.feedback_summary ?? '',
      });
      setAnalysisResult(parsed);
      setStatus('result');
      Speech.speak(parsed.feedback_summary ?? '', { rate: 0.9 });

      clearTimeout(dismissTimer.current);
      dismissTimer.current = setTimeout(() => {
        setStatus('idle');
        setAnalysisResult(null);
      }, AUTO_DISMISS);
    } catch (err) {
      console.error('Claude analysis error:', err);
      setErrorNote('Analysis failed — retrying…');
      setStatus('idle');
    }
  }

  // ── Cleanup on blur ─────────────────────────────────────────────────────────
  useEffect(() => {
    if (!isFocused) {
      Speech.stop();
      clearTimeout(dismissTimer.current);
    }
  }, [isFocused]);

  // ── Rim calibration ─────────────────────────────────────────────────────────

  function onCameraPress(e) {
    if (!calibrating) return;
    const { locationX, locationY } = e.nativeEvent;
    const cx = clamp01(locationX / camSize.w);
    const cy = clamp01(locationY / camSize.h);
    const w = rimBox?.w ?? DEFAULT_RIM.w;
    const h = rimBox?.h ?? DEFAULT_RIM.h;
    setRimBox({ x: clamp01(cx - w / 2), y: clamp01(cy - h / 2), w, h });
  }

  function resizeRim(delta) {
    setRimBox(prev => {
      const base = prev ?? DEFAULT_RIM;
      const cx = base.x + base.w / 2;
      const cy = base.y + base.h / 2;
      const w = Math.max(0.08, Math.min(0.8, base.w + delta));
      const h = w * (DEFAULT_RIM.h / DEFAULT_RIM.w);
      return { x: clamp01(cx - w / 2), y: clamp01(cy - h / 2), w, h };
    });
  }

  async function saveCalibration() {
    setCalibrating(false);
    try { await AsyncStorage.setItem(STORE_RIM, JSON.stringify(rimBox ?? DEFAULT_RIM)); } catch {}
    if (!rimBox) setRimBox(DEFAULT_RIM);
  }

  function startCalibration() {
    if (sessionActive) pauseSession();
    if (!rimBox) setRimBox(DEFAULT_RIM);
    setCalibrating(true);
  }

  async function toggleEngine(toClaude) {
    const next = toClaude ? 'claude' : 'onDevice';
    setEngine(next);
    setStatus('idle');
    try { await AsyncStorage.setItem(STORE_ENGINE, next); } catch {}
  }

  // ── Session actions ─────────────────────────────────────────────────────────

  function startSession() {
    if (engine === 'onDevice' && !rimBox) { startCalibration(); return; }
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
    setBallDot(null);
  }

  function endSession() {
    clearTimeout(dismissTimer.current);
    Speech.stop();
    setSessionActive(false);
    const durationMs = startTime.current ? Date.now() - startTime.current : 0;
    navigation.navigate('SessionSummary', {
      shots, makes, misses,
      accuracy: pct,
      duration: formatDuration(durationMs),
      startedAt: startTime.current ?? Date.now(),
    });
  }

  // ── Camera section ─────────────────────────────────────────────────────────

  function renderCameraArea() {
    if (!hasPermission) {
      return (
        <View style={styles.cameraBox}>
          <Ionicons name="videocam-outline" size={36} color={colors.textMuted} />
          <Text style={styles.cameraLabel}>Camera access required</Text>
          <Text style={styles.cameraSub}>On-device shot tracking needs your camera</Text>
          <TouchableOpacity style={styles.grantBtn} onPress={requestPermission}>
            <Text style={styles.grantBtnText}>Grant Access</Text>
          </TouchableOpacity>
        </View>
      );
    }
    if (!device) {
      return (
        <View style={styles.cameraBox}>
          <ActivityIndicator color={colors.textMuted} />
          <Text style={styles.cameraSub}>Starting camera…</Text>
        </View>
      );
    }

    return (
      <Pressable
        style={styles.cameraBox}
        onPress={onCameraPress}
        onLayout={e => setCamSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
      >
        <Camera
          ref={cameraRef}
          style={StyleSheet.absoluteFill}
          device={device}
          isActive={isFocused}
          photo={engine === 'claude'}
          pixelFormat={engine === 'onDevice' ? 'rgb' : 'native'}
          frameProcessor={engine === 'onDevice' ? frameProcessor : undefined}
        />

        {/* Rim box (calibrated target the ball must pass through) */}
        {rimBox && (
          <View
            style={[
              styles.rimBox,
              calibrating && styles.rimBoxActive,
              {
                left:   `${rimBox.x * 100}%`,
                top:    `${rimBox.y * 100}%`,
                width:  `${rimBox.w * 100}%`,
                height: `${rimBox.h * 100}%`,
              },
            ]}
          >
            <Text style={styles.rimLabel}>Rim</Text>
          </View>
        )}

        {/* Debug: live ball detection dot */}
        {showDebug && ballDot && (
          <View
            style={[
              styles.ballDot,
              { left: `${ballDot.x * 100}%`, top: `${ballDot.y * 100}%` },
            ]}
          />
        )}

        {/* Calibration instructions */}
        {calibrating && (
          <View style={styles.calibOverlay} pointerEvents="none">
            <Text style={styles.calibText}>Tap where the rim is</Text>
          </View>
        )}

        {/* Analyzing overlay (Claude fallback) */}
        {(status === 'capturing' || status === 'analyzing') && (
          <View style={styles.cameraOverlay}>
            <ActivityIndicator color={status === 'analyzing' ? colors.accent : '#fff'} size="small" />
            <Text style={[styles.cameraOverlayText, status === 'analyzing' && { color: colors.accent }]}>
              {status === 'capturing' ? 'Capturing…' : 'Analyzing…'}
            </Text>
          </View>
        )}

        {/* Watching badge */}
        {status === 'idle' && !calibrating && (
          <View style={styles.watchingBadge}>
            <View style={[styles.watchingDot, { backgroundColor: sessionActive ? colors.make : colors.textMuted }]} />
            <Text style={styles.watchingText}>
              {!sessionActive ? 'Paused'
                : engine === 'onDevice' ? 'On-device · watching' : 'Claude · watching'}
            </Text>
          </View>
        )}
      </Pressable>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  const liveDotColor = !sessionActive ? colors.textMuted : status === 'idle' ? '#EF4444' : colors.accent;
  const liveLabel    = !sessionActive ? 'READY' : status === 'idle' ? 'LIVE' : status.toUpperCase();

  return (
    <SafeAreaView style={styles.container}>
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

      <View style={styles.cameraPad}>{renderCameraArea()}</View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        {/* Calibration controls */}
        {calibrating ? (
          <View style={styles.calibBar}>
            <Text style={styles.calibBarLabel}>Rim size</Text>
            <TouchableOpacity style={styles.calibBtn} onPress={() => resizeRim(-0.04)}>
              <Ionicons name="remove" size={18} color={colors.text} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.calibBtn} onPress={() => resizeRim(0.04)}>
              <Ionicons name="add" size={18} color={colors.text} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.calibDone} onPress={saveCalibration}>
              <Text style={styles.calibDoneText}>Done</Text>
            </TouchableOpacity>
          </View>
        ) : (
          <TouchableOpacity style={styles.calibLink} onPress={startCalibration}>
            <Ionicons name="locate-outline" size={15} color={colors.accent} />
            <Text style={styles.calibLinkText}>
              {rimBox ? 'Recalibrate rim' : 'Calibrate rim to start'}
            </Text>
          </TouchableOpacity>
        )}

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

        {status === 'result' && analysisResult && (
          <ResultCard result={analysisResult} onDismiss={dismiss} />
        )}

        <Text style={styles.statusLine}>
          {errorNote
            ? errorNote
            : status === 'capturing' ? 'Capturing frames…'
            : status === 'analyzing' ? 'Checking frames with Claude…'
            : status === 'result'    ? 'Logged — resuming scan'
            : calibrating            ? 'Tap the rim, adjust size, then Done'
            : sessionActive
              ? (total === 0 ? 'Watching for shots…' : `${total} shot${total === 1 ? '' : 's'} tracked · watching`)
              : (rimBox ? 'Mount your phone, then Start Training' : 'Calibrate the rim to begin')}
        </Text>

        {/* Start / Pause */}
        {!sessionActive ? (
          <TouchableOpacity
            style={[styles.sessionBtn, styles.startBtn, (!hasPermission || calibrating) && styles.sessionBtnDisabled]}
            onPress={startSession}
            disabled={!hasPermission || calibrating}
            activeOpacity={0.8}
          >
            <Ionicons name="play" size={18} color="#000" />
            <Text style={styles.startBtnText}>Start Training</Text>
          </TouchableOpacity>
        ) : (
          <TouchableOpacity style={[styles.sessionBtn, styles.pauseBtn]} onPress={pauseSession} activeOpacity={0.8}>
            <Ionicons name="pause" size={18} color={colors.accent} />
            <Text style={styles.pauseBtnText}>Pause Detection</Text>
          </TouchableOpacity>
        )}

        {/* Shooting zone */}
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
                <Text style={[styles.zoneChipText, active && styles.zoneChipTextActive]}>{zone}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {/* Manual override */}
        <Text style={styles.manualLabel}>Manual Override</Text>
        <View style={styles.buttonRow}>
          <TouchableOpacity style={[styles.shotBtn, styles.makeBtn]} onPress={() => recordManually('Make')} activeOpacity={0.75}>
            <Ionicons name="checkmark" size={22} color="#fff" />
            <Text style={styles.shotBtnText}>Make</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.shotBtn, styles.missBtn]} onPress={() => recordManually('Miss')} activeOpacity={0.75}>
            <Ionicons name="close" size={22} color="#fff" />
            <Text style={styles.shotBtnText}>Miss</Text>
          </TouchableOpacity>
        </View>

        {/* Detection settings */}
        <Text style={styles.manualLabel}>Detection</Text>
        <View style={styles.settingRow}>
          <View style={styles.settingText}>
            <Text style={styles.settingLabel}>Use Claude fallback</Text>
            <Text style={styles.settingSub}>
              {engine === 'claude' ? 'Cloud AI vision (needs network + API key)' : 'On-device tracking (offline, free)'}
            </Text>
          </View>
          <Switch
            value={engine === 'claude'}
            onValueChange={toggleEngine}
            trackColor={{ true: colors.accent, false: colors.border }}
          />
        </View>
        <View style={styles.settingRow}>
          <View style={styles.settingText}>
            <Text style={styles.settingLabel}>Show detection debug</Text>
            <Text style={styles.settingSub}>Overlay the live ball dot to tune aim</Text>
          </View>
          <Switch
            value={showDebug}
            onValueChange={setShowDebug}
            trackColor={{ true: colors.accent, false: colors.border }}
          />
        </View>

        {/* End session */}
        <TouchableOpacity
          style={[styles.endBtn, total === 0 && styles.endBtnDisabled]}
          onPress={endSession}
          disabled={total === 0}
          activeOpacity={0.7}
        >
          <Text style={[styles.endBtnText, total === 0 && styles.endBtnTextDisabled]}>End Session</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: spacing.lg, paddingTop: spacing.md, paddingBottom: spacing.sm,
  },
  headerTitle: { fontSize: 20, fontWeight: '700', color: colors.text },
  headerRight: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  newBtn: { paddingHorizontal: 10, paddingVertical: 5 },
  newBtnText: { fontSize: 13, color: colors.textMuted, fontWeight: '500' },
  liveBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: colors.surface, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 20,
  },
  liveDot: { width: 6, height: 6, borderRadius: 3 },
  liveText: { fontSize: 11, fontWeight: '700', color: colors.text, letterSpacing: 1 },
  cameraPad: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  cameraBox: {
    width: '100%', aspectRatio: 16 / 9, backgroundColor: colors.surface,
    borderRadius: 14, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  cameraLabel: { color: colors.textMuted, fontSize: 14, fontWeight: '600' },
  cameraSub: { color: colors.textMuted, fontSize: 12, opacity: 0.7 },
  grantBtn: { marginTop: 4, backgroundColor: colors.accent, paddingHorizontal: 20, paddingVertical: 8, borderRadius: 8 },
  grantBtnText: { color: '#000', fontWeight: '700', fontSize: 13 },
  rimBox: {
    position: 'absolute', pointerEvents: 'none',
    borderWidth: 2, borderColor: colors.accent, borderRadius: 6, backgroundColor: colors.accent + '1A',
  },
  rimBoxActive: { borderColor: '#fff', borderStyle: 'dashed' },
  rimLabel: {
    position: 'absolute', top: -16, left: -1, fontSize: 10, fontWeight: '700', color: '#000',
    backgroundColor: colors.accent, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4, overflow: 'hidden',
  },
  ballDot: {
    position: 'absolute', width: 14, height: 14, borderRadius: 7, marginLeft: -7, marginTop: -7,
    backgroundColor: '#FF7A00', borderWidth: 2, borderColor: '#fff',
  },
  calibOverlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 12 },
  calibText: {
    color: '#fff', fontSize: 13, fontWeight: '600',
    backgroundColor: 'rgba(0,0,0,0.55)', paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12,
  },
  cameraOverlay: {
    ...StyleSheet.absoluteFillObject, backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center', justifyContent: 'center', gap: 8,
  },
  cameraOverlayText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  watchingBadge: {
    position: 'absolute', bottom: 10, left: 10, flexDirection: 'row', alignItems: 'center', gap: 5,
    backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12,
  },
  watchingDot: { width: 6, height: 6, borderRadius: 3 },
  watchingText: { color: '#fff', fontSize: 11, fontWeight: '500' },
  scroll: { flex: 1 },
  scrollContent: { paddingHorizontal: spacing.lg, paddingBottom: 32, gap: spacing.sm },
  calibLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 4 },
  calibLinkText: { color: colors.accent, fontSize: 13, fontWeight: '600' },
  calibBar: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  calibBarLabel: { flex: 1, fontSize: 13, color: colors.textMuted, fontWeight: '600' },
  calibBtn: {
    width: 40, height: 36, borderRadius: 8, borderWidth: 1, borderColor: colors.border,
    backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center',
  },
  calibDone: { backgroundColor: colors.accent, paddingHorizontal: 18, height: 36, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  calibDoneText: { color: '#000', fontWeight: '700', fontSize: 14 },
  statsRow: {
    flexDirection: 'row', backgroundColor: colors.surface, borderRadius: 14,
    paddingVertical: spacing.md, paddingHorizontal: spacing.sm,
  },
  statBox: { flex: 1, alignItems: 'center' },
  statDivider: { width: 1, backgroundColor: colors.border, marginVertical: 4 },
  statValue: { fontSize: 30, fontWeight: '700' },
  statLabel: { fontSize: 11, color: colors.textMuted, marginTop: 2, textTransform: 'uppercase', letterSpacing: 0.5 },
  statusLine: { textAlign: 'center', color: colors.textMuted, fontSize: 12 },
  sessionBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    paddingVertical: spacing.md, borderRadius: 12,
  },
  sessionBtnDisabled: { opacity: 0.4 },
  startBtn: { backgroundColor: colors.accent },
  startBtnText: { color: '#000', fontWeight: '700', fontSize: 15 },
  pauseBtn: { borderWidth: 1, borderColor: colors.accent, backgroundColor: colors.accent + '14' },
  pauseBtnText: { color: colors.accent, fontWeight: '700', fontSize: 15 },
  manualLabel: {
    fontSize: 11, color: colors.textMuted, fontWeight: '600', letterSpacing: 0.8,
    textTransform: 'uppercase', marginTop: spacing.xs,
  },
  zoneRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm },
  zoneChip: {
    flexGrow: 1, flexBasis: '30%', alignItems: 'center', paddingVertical: spacing.sm + 2,
    borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface,
  },
  zoneChipActive: { borderColor: colors.accent, backgroundColor: colors.accent + '1F' },
  zoneChipText: { fontSize: 13, fontWeight: '600', color: colors.textMuted },
  zoneChipTextActive: { color: colors.accent },
  buttonRow: { flexDirection: 'row', gap: spacing.sm },
  shotBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    paddingVertical: spacing.md, borderRadius: 12,
  },
  makeBtn: { backgroundColor: '#166534', borderWidth: 1, borderColor: colors.make },
  missBtn: { backgroundColor: '#7f1d1d', borderWidth: 1, borderColor: colors.miss },
  shotBtnText: { color: '#fff', fontWeight: '700', fontSize: 15 },
  settingRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.surface,
    borderRadius: 12, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
  },
  settingText: { flex: 1 },
  settingLabel: { fontSize: 14, color: colors.text, fontWeight: '600' },
  settingSub: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
  endBtn: {
    borderWidth: 1, borderColor: colors.accent, borderRadius: 12, paddingVertical: spacing.md,
    alignItems: 'center', marginTop: spacing.xs,
  },
  endBtnDisabled: { borderColor: colors.border },
  endBtnText: { color: colors.accent, fontWeight: '600', fontSize: 15 },
  endBtnTextDisabled: { color: colors.textMuted },
});
