import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
  ScrollView,
} from 'react-native';
import { useState, useRef, useCallback } from 'react';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { Accelerometer } from 'expo-sensors';
import * as Speech from 'expo-speech';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing } from '../theme';
import { ANTHROPIC_API_KEY } from '../config';

const SHOT_THRESHOLD = 1.8;     // g-force magnitude to trigger detection
const DEBOUNCE_MS   = 3000;     // min ms between shots
const AUTO_DISMISS  = 8000;     // ms before result card auto-clears

// Court zones — every shot is stamped with the currently selected zone so the
// Shot Chart and Session Summary can build their per-zone heat maps.
const ZONES = ['Left', 'Paint', 'Right', 'Mid', 'FT', '3PT'];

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

// ── Error card ───────────────────────────────────────────────────────────────

function ErrorCard({ onRetry, onDismiss }) {
  return (
    <View style={[rcStyles.card, { borderColor: colors.miss + '44' }]}>
      <View style={rcStyles.topRow}>
        <Ionicons name="warning-outline" size={20} color={colors.miss} />
        <Text style={[rcStyles.resultLabel, { color: colors.miss, flex: 1 }]}>
          Analysis failed
        </Text>
        <TouchableOpacity onPress={onDismiss} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
          <Ionicons name="close" size={18} color={colors.textMuted} />
        </TouchableOpacity>
      </View>
      <Text style={rcStyles.summary}>Could not analyze the shot. Check your API key or try again.</Text>
      <TouchableOpacity style={errStyles.retryBtn} onPress={onRetry}>
        <Text style={errStyles.retryText}>Retry Analysis</Text>
      </TouchableOpacity>
    </View>
  );
}

const errStyles = StyleSheet.create({
  retryBtn: {
    borderWidth: 1,
    borderColor: colors.accent,
    borderRadius: 8,
    paddingVertical: 8,
    alignItems: 'center',
    marginTop: 2,
  },
  retryText: {
    color: colors.accent,
    fontWeight: '600',
    fontSize: 13,
  },
});

// ── Main screen ──────────────────────────────────────────────────────────────

export default function LiveTrackingScreen({ navigation }) {
  const cameraRef = useRef(null);
  const [permission, requestPermission] = useCameraPermissions();

  const [shots,          setShots]          = useState([]);
  const [status,         setStatus]         = useState('idle');
  const [analysisResult, setAnalysisResult] = useState(null);
  const [capturedFrames, setCapturedFrames] = useState(null);
  const [selectedZone,   setSelectedZone]   = useState('Mid');

  // Keep a ref in sync so the accelerometer capture closure reads the live zone
  const selectedZoneRef = useRef(selectedZone);
  selectedZoneRef.current = selectedZone;

  // Stable refs
  const startTime     = useRef(null);
  const lastShotTime  = useRef(0);
  const isCapturing   = useRef(false);
  const cameraReady   = useRef(false);
  const statusRef     = useRef('idle');
  const dismissTimer  = useRef(null);
  const doCapture     = useRef(null); // updated every render

  // Keep statusRef in sync without adding status to effect deps
  statusRef.current = status;

  const makes = shots.filter(s => s.result === 'Make').length;
  const misses = shots.filter(s => s.result === 'Miss').length;
  const total  = shots.length;
  const pct    = total > 0 ? Math.round((makes / total) * 100) : 0;
  const pctColor = total === 0 ? colors.text : pct >= 50 ? colors.make : colors.miss;

  // Accelerometer — runs only while this tab is focused
  useFocusEffect(
    useCallback(() => {
      Accelerometer.setUpdateInterval(100);
      const sub = Accelerometer.addListener(({ x, y, z }) => {
        const mag = Math.sqrt(x * x + y * y + z * z);
        const now = Date.now();
        if (
          mag > SHOT_THRESHOLD &&
          !isCapturing.current &&
          statusRef.current === 'idle' &&
          now - lastShotTime.current > DEBOUNCE_MS &&
          cameraReady.current
        ) {
          doCapture.current?.();
        }
      });
      return () => sub.remove();
    }, [])
  );

  // ── Capture sequence ───────────────────────────────────────────────────────

  async function captureAndAnalyze() {
    if (isCapturing.current || !cameraRef.current) return;
    isCapturing.current = true;
    lastShotTime.current = Date.now();
    if (startTime.current === null) startTime.current = Date.now();
    setStatus('capturing');

    try {
      const f1 = await cameraRef.current.takePictureAsync({ base64: true, quality: 0.5 });
      await delay(200);
      const f2 = await cameraRef.current.takePictureAsync({ base64: true, quality: 0.5 });
      await delay(300);
      const f3 = await cameraRef.current.takePictureAsync({ base64: true, quality: 0.5 });

      const frames = [f1.base64, f2.base64, f3.base64];
      setCapturedFrames(frames);
      await analyzeFrames(frames);
    } catch (err) {
      console.error('Capture error:', err);
      setStatus('error');
      isCapturing.current = false;
    }
  }

  // Keep ref current every render so the accelerometer closure can call it
  doCapture.current = captureAndAnalyze;

  // ── API call ───────────────────────────────────────────────────────────────

  async function analyzeFrames(frames) {
    setStatus('analyzing');
    try {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-sonnet-4-20250514',
          max_tokens: 512,
          system:
            'You are a basketball shot analyst. Analyze these 3 frames of a basketball shot and return ONLY a JSON object.',
          messages: [
            {
              role: 'user',
              content: [
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frames[0] } },
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frames[1] } },
                { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: frames[2] } },
                {
                  type: 'text',
                  text: 'These frames are pre-release, release, and follow-through. Return ONLY this JSON with no other text: {"result":"make"|"miss","confidence":0-100,"form_tips":["tip1","tip2"],"shot_score":0-100,"feedback_summary":"one sentence"}',
                },
              ],
            },
          ],
        }),
      });

      if (!res.ok) throw new Error(`API ${res.status}`);

      const data  = await res.json();
      const text  = data.content?.[0]?.text ?? '';
      const match = text.match(/\{[\s\S]*\}/);
      if (!match) throw new Error('No JSON in response');
      const parsed = JSON.parse(match[0]);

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
      setStatus('error');
    } finally {
      isCapturing.current = false;
    }
  }

  // ── Actions ────────────────────────────────────────────────────────────────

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

  function retry() {
    if (capturedFrames) analyzeFrames(capturedFrames);
  }

  function newSession() {
    clearTimeout(dismissTimer.current);
    Speech.stop();
    setShots([]);
    startTime.current   = null;
    lastShotTime.current = 0;
    isCapturing.current  = false;
    setStatus('idle');
    setAnalysisResult(null);
    setCapturedFrames(null);
  }

  function endSession() {
    clearTimeout(dismissTimer.current);
    Speech.stop();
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
          onCameraReady={() => { cameraReady.current = true; }}
        />
        {/* Overlay when not idle */}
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
        {/* Idle indicator */}
        {status === 'idle' && (
          <View style={styles.watchingBadge}>
            <View style={styles.watchingDot} />
            <Text style={styles.watchingText}>Watching for shots</Text>
          </View>
        )}
      </View>
    );
  }

  // ── Render ─────────────────────────────────────────────────────────────────

  const liveDotColor = status === 'idle' ? '#EF4444' : colors.accent;
  const liveLabel    = status === 'idle' ? 'LIVE' : status.toUpperCase();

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

        {/* Result / Error cards */}
        {status === 'result' && analysisResult && (
          <ResultCard result={analysisResult} onDismiss={dismiss} />
        )}
        {status === 'error' && (
          <ErrorCard onRetry={retry} onDismiss={() => setStatus('idle')} />
        )}

        {/* Status line */}
        <Text style={styles.statusLine}>
          {status === 'idle'      && (total === 0 ? 'Ready — swing to detect a shot' : `${total} shot${total === 1 ? '' : 's'} tracked`)}
          {status === 'capturing' && 'Shot detected — capturing frames…'}
          {status === 'analyzing' && 'Sending to AI for analysis…'}
          {status === 'result'    && 'Logged — ready for next shot'}
          {status === 'error'     && 'Analysis failed'}
        </Text>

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
    backgroundColor: colors.make,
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
