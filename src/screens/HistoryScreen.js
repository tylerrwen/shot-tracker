import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  TouchableOpacity,
  Alert,
  useWindowDimensions,
} from 'react-native';
import { useState, useCallback } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { colors, spacing } from '../theme';

function formatSessionDate(idStr) {
  const d = new Date(parseInt(idStr));
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const sessionDay = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const timeStr = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  if (sessionDay === todayStart) return `Today, ${timeStr}`;
  if (sessionDay === todayStart - 86400000) return `Yesterday, ${timeStr}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${timeStr}`;
}

function computeStreak(sessions) {
  if (sessions.length === 0) return 0;

  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

  const daySet = new Set(
    sessions.map(s => {
      const d = new Date(parseInt(s.id));
      return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    })
  );

  const days = Array.from(daySet).sort((a, b) => b - a);

  if (days[0] !== todayStart && days[0] !== todayStart - 86400000) return 0;

  let streak = 1;
  for (let i = 1; i < days.length; i++) {
    if (days[i - 1] - days[i] === 86400000) streak++;
    else break;
  }
  return streak;
}

function accuracyColor(pct) {
  if (pct >= 60) return colors.make;
  if (pct >= 45) return colors.accent;
  return colors.miss;
}

function dotColor(pct) {
  if (pct >= 50) return colors.make;
  if (pct >= 35) return colors.accent;
  return colors.miss;
}

function TrendChart({ sessions, width }) {
  const data = sessions.slice(0, 10).reverse(); // oldest → newest, max 10
  if (data.length < 2) return null;

  const H = 80;
  const PX = 12;
  const PY = 10;
  const chartW = width - PX * 2;
  const chartH = H - PY * 2;
  const n = data.length;

  const pts = data.map((s, i) => ({
    x: PX + (i / (n - 1)) * chartW,
    y: PY + (1 - s.accuracy / 100) * chartH,
    pct: s.accuracy,
  }));

  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x},${p.y}`).join(' ');
  const areaPath = `${linePath} L${pts[n - 1].x},${H - PY} L${pts[0].x},${H - PY} Z`;
  const refY = PY + 0.5 * chartH;

  return (
    <View style={[chartStyles.wrapper, { width }]}>
      <Svg width={width} height={H}>
        <Line
          x1={PX} y1={refY} x2={width - PX} y2={refY}
          stroke={colors.border} strokeWidth={1} strokeDasharray="4 3"
        />
        <Path d={areaPath} fill={colors.accent + '1A'} />
        <Path
          d={linePath} fill="none"
          stroke={colors.accent} strokeWidth={2}
          strokeLinecap="round" strokeLinejoin="round"
        />
        {pts.map((p, i) => (
          <Circle key={i} cx={p.x} cy={p.y} r={3.5} fill={dotColor(p.pct)} />
        ))}
      </Svg>
      <View style={chartStyles.refLabel}>
        <Text style={chartStyles.refText}>50%</Text>
      </View>
    </View>
  );
}

const chartStyles = StyleSheet.create({
  wrapper: { position: 'relative' },
  refLabel: {
    position: 'absolute',
    right: 4,
    top: 10 + 0.5 * (80 - 20) - 8,
  },
  refText: {
    fontSize: 9,
    color: colors.border,
    fontWeight: '500',
  },
});

export default function HistoryScreen({ navigation }) {
  const { width: screenWidth } = useWindowDimensions();
  const chartWidth = screenWidth - spacing.lg * 2;
  const [sessions, setSessions] = useState(null);

  useFocusEffect(
    useCallback(() => {
      AsyncStorage.getItem('sessions').then(raw => {
        setSessions(raw ? JSON.parse(raw) : []);
      });
    }, [])
  );

  async function deleteSession(id) {
    const updated = sessions.filter(s => s.id !== id);
    setSessions(updated);
    await AsyncStorage.setItem('sessions', JSON.stringify(updated));
  }

  function confirmDelete(session) {
    Alert.alert(
      'Delete Session',
      `Delete session from ${formatSessionDate(session.id)}?`,
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => deleteSession(session.id) },
      ]
    );
  }

  if (sessions === null) {
    return <SafeAreaView style={styles.container} />;
  }

  const streak = computeStreak(sessions);
  const avgAccuracy =
    sessions.length > 0
      ? Math.round(sessions.reduce((a, s) => a + s.accuracy, 0) / sessions.length)
      : 0;
  const totalShots = sessions.reduce((a, s) => a + s.shots, 0);

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        <Text style={styles.title}>History</Text>

        {/* Top stats */}
        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <View style={styles.streakRow}>
              <Ionicons name="flame" size={22} color={colors.accent} />
              <Text style={[styles.statValue, { color: colors.accent }]}>{streak}</Text>
            </View>
            <Text style={styles.statLabel}>Day Streak</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={styles.statValue}>
              {sessions.length > 0 ? `${avgAccuracy}%` : '—'}
            </Text>
            <Text style={styles.statLabel}>Avg Accuracy</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{totalShots}</Text>
            <Text style={styles.statLabel}>Total Shots</Text>
          </View>
        </View>

        {/* Accuracy trend */}
        {sessions.length >= 2 && (
          <>
            <Text style={styles.sectionLabel}>Accuracy Trend</Text>
            <View style={styles.trendCard}>
              <TrendChart sessions={sessions} width={chartWidth} />
            </View>
          </>
        )}

        {/* Recent sessions */}
        <Text style={styles.sectionLabel}>Recent Sessions</Text>

        {sessions.length === 0 ? (
          <View style={styles.emptyState}>
            <Ionicons name="basketball-outline" size={36} color={colors.textMuted} />
            <Text style={styles.emptyText}>No sessions yet</Text>
            <Text style={styles.emptySubtext}>
              Complete a session from the Track tab to see it here.
            </Text>
          </View>
        ) : (
          <View style={styles.sessionList}>
            {sessions.map((session, i) => (
              <TouchableOpacity
                key={session.id}
                style={[
                  styles.sessionRow,
                  i < sessions.length - 1 && styles.sessionRowBorder,
                ]}
                onPress={() => navigation.navigate('SessionDetail', { session })}
                onLongPress={() => confirmDelete(session)}
                activeOpacity={0.7}
                delayLongPress={400}
              >
                <View style={styles.sessionLeft}>
                  <Text style={styles.sessionDate}>{formatSessionDate(session.id)}</Text>
                  <Text style={styles.sessionMeta}>
                    {session.shots} shots · {session.duration}
                  </Text>
                </View>
                <Text
                  style={[
                    styles.sessionAccuracy,
                    { color: accuracyColor(session.accuracy) },
                  ]}
                >
                  {session.accuracy}%
                </Text>
                <Ionicons
                  name="chevron-forward"
                  size={16}
                  color={colors.textMuted}
                  style={styles.chevron}
                />
              </TouchableOpacity>
            ))}
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  scroll: {
    padding: spacing.lg,
    paddingBottom: 48,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: colors.text,
    marginBottom: spacing.lg,
  },
  statsRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.lg,
    alignItems: 'center',
  },
  statBox: {
    flex: 1,
    alignItems: 'center',
  },
  statDivider: {
    width: 1,
    height: 44,
    backgroundColor: colors.border,
  },
  streakRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2,
  },
  statValue: {
    fontSize: 28,
    fontWeight: '700',
    color: colors.text,
  },
  statLabel: {
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 2,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  sectionLabel: {
    fontSize: 12,
    color: colors.textMuted,
    fontWeight: '600',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: spacing.sm,
  },
  trendCard: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    overflow: 'hidden',
    marginBottom: spacing.lg,
  },
  sessionList: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    overflow: 'hidden',
  },
  sessionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.md,
  },
  sessionRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  sessionLeft: {
    flex: 1,
  },
  sessionDate: {
    fontSize: 14,
    color: colors.text,
    fontWeight: '500',
  },
  sessionMeta: {
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 2,
  },
  sessionAccuracy: {
    fontSize: 20,
    fontWeight: '700',
  },
  chevron: {
    marginLeft: spacing.xs,
  },
  emptyState: {
    alignItems: 'center',
    paddingVertical: spacing.xl * 2,
    gap: spacing.sm,
  },
  emptyText: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.textMuted,
    marginTop: spacing.sm,
  },
  emptySubtext: {
    fontSize: 13,
    color: colors.textMuted,
    textAlign: 'center',
    opacity: 0.7,
    lineHeight: 18,
  },
});
