import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  TouchableOpacity,
  ActivityIndicator,
} from 'react-native';
import { useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { colors, spacing } from '../theme';

const ZONES = ['Left', 'Paint', 'Right', 'Mid', 'FT', '3PT'];

function getZoneStats(shots) {
  const stats = {};
  for (const zone of ZONES) {
    const zoned = shots.filter(s => s.zone === zone);
    stats[zone] = { makes: zoned.filter(s => s.result === 'Make').length, total: zoned.length };
  }
  return stats;
}

export default function SessionSummaryScreen({ route, navigation }) {
  const params = route.params;
  const [saving, setSaving] = useState(false);

  if (!params) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.emptyState}>
          <Text style={styles.emptyTitle}>No Active Session</Text>
          <Text style={styles.emptySubtitle}>
            Track shots from the Track tab, then tap End Session.
          </Text>
        </View>
      </SafeAreaView>
    );
  }

  const { shots, makes, misses, accuracy, duration, startedAt } = params;
  const total = shots.length;
  const pctColor = accuracy >= 50 ? colors.make : accuracy >= 35 ? colors.accent : colors.miss;
  const zoneStats = getZoneStats(shots);
  const hasZoneData = shots.some(s => s.zone !== null);

  async function saveAndDone() {
    setSaving(true);
    const session = {
      id: String(startedAt),
      shots: total,
      makes,
      accuracy,
      duration,
      shotLog: shots,
    };
    try {
      const raw = await AsyncStorage.getItem('sessions');
      const existing = raw ? JSON.parse(raw) : [];
      await AsyncStorage.setItem('sessions', JSON.stringify([session, ...existing]));
    } finally {
      setSaving(false);
    }
    navigation.navigate('Main', { screen: 'History' });
  }

  function discard() {
    navigation.goBack();
  }

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <TouchableOpacity onPress={discard} style={styles.discardBtn}>
          <Text style={styles.discardText}>Discard</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Session Summary</Text>
        <TouchableOpacity
          onPress={saveAndDone}
          style={styles.saveBtn}
          disabled={saving}
        >
          {saving
            ? <ActivityIndicator size="small" color={colors.accent} />
            : <Text style={styles.saveText}>Save</Text>
          }
        </TouchableOpacity>
      </View>

      <ScrollView
        contentContainerStyle={styles.scroll}
        showsVerticalScrollIndicator={false}
      >
        {/* Top stats */}
        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{total}</Text>
            <Text style={styles.statLabel}>Shots</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={[styles.statValue, { color: pctColor }]}>{accuracy}%</Text>
            <Text style={styles.statLabel}>Accuracy</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{duration}</Text>
            <Text style={styles.statLabel}>Duration</Text>
          </View>
        </View>

        {/* Makes / Misses */}
        <View style={styles.makesMissesRow}>
          <View style={[styles.makesMissesBox, styles.makesBox]}>
            <Text style={[styles.makesMissesValue, { color: colors.make }]}>{makes}</Text>
            <Text style={styles.makesMissesLabel}>Makes</Text>
          </View>
          <View style={[styles.makesMissesBox, styles.missesBox]}>
            <Text style={[styles.makesMissesValue, { color: colors.miss }]}>{misses}</Text>
            <Text style={styles.makesMissesLabel}>Misses</Text>
          </View>
        </View>

        {/* Zone breakdown */}
        {hasZoneData && (
          <>
            <Text style={styles.sectionLabel}>Zone Breakdown</Text>
            <View style={styles.zoneGrid}>
              {ZONES.map(zone => {
                const { makes: zm, total: zt } = zoneStats[zone];
                const pct = zt > 0 ? Math.round((zm / zt) * 100) : null;
                const cellColor =
                  pct === null
                    ? colors.textMuted
                    : pct >= 50
                    ? colors.make
                    : pct >= 35
                    ? colors.accent
                    : colors.miss;
                return (
                  <View key={zone} style={styles.zoneCell}>
                    <Text style={styles.zoneName}>{zone}</Text>
                    {pct !== null ? (
                      <>
                        <Text style={[styles.zonePct, { color: cellColor }]}>{pct}%</Text>
                        <Text style={styles.zoneFrac}>{zm}/{zt}</Text>
                      </>
                    ) : (
                      <Text style={styles.zoneEmpty}>—</Text>
                    )}
                  </View>
                );
              })}
            </View>
          </>
        )}

        {/* Shot log */}
        <Text style={styles.sectionLabel}>Shot Log</Text>
        <View style={styles.logList}>
          {shots.map((shot, i) => (
            <View
              key={i}
              style={[styles.logRow, i < shots.length - 1 && styles.logRowBorder]}
            >
              <Text style={styles.logIndex}>{i + 1}</Text>
              <View
                style={[
                  styles.resultBadge,
                  {
                    backgroundColor:
                      shot.result === 'Make'
                        ? colors.make + '22'
                        : colors.miss + '22',
                  },
                ]}
              >
                <Text
                  style={[
                    styles.resultText,
                    { color: shot.result === 'Make' ? colors.make : colors.miss },
                  ]}
                >
                  {shot.result}
                </Text>
              </View>
              {shot.zone && (
                <View style={styles.zoneBadge}>
                  <Text style={styles.zoneBadgeText}>{shot.zone}</Text>
                </View>
              )}
              <Text style={styles.logTime}>{shot.elapsed}</Text>
            </View>
          ))}
        </View>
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
    paddingBottom: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  headerTitle: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.text,
  },
  discardBtn: {
    width: 64,
  },
  discardText: {
    fontSize: 14,
    color: colors.textMuted,
  },
  saveBtn: {
    width: 64,
    alignItems: 'flex-end',
  },
  saveText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.accent,
  },
  emptyState: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    gap: spacing.sm,
  },
  emptyTitle: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.text,
  },
  emptySubtitle: {
    fontSize: 14,
    color: colors.textMuted,
    textAlign: 'center',
    lineHeight: 20,
  },
  scroll: {
    padding: spacing.lg,
    paddingBottom: 48,
  },
  statsRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.sm,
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
  makesMissesRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  makesMissesBox: {
    flex: 1,
    borderRadius: 12,
    paddingVertical: spacing.md,
    alignItems: 'center',
  },
  makesBox: {
    backgroundColor: colors.make + '18',
    borderWidth: 1,
    borderColor: colors.make + '44',
  },
  missesBox: {
    backgroundColor: colors.miss + '18',
    borderWidth: 1,
    borderColor: colors.miss + '44',
  },
  makesMissesValue: {
    fontSize: 26,
    fontWeight: '700',
  },
  makesMissesLabel: {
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
  zoneGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  zoneCell: {
    width: '30%',
    flexGrow: 1,
    backgroundColor: colors.surface,
    borderRadius: 10,
    paddingVertical: spacing.md,
    alignItems: 'center',
    gap: 2,
  },
  zoneName: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  zonePct: {
    fontSize: 22,
    fontWeight: '700',
  },
  zoneFrac: {
    fontSize: 11,
    color: colors.textMuted,
  },
  zoneEmpty: {
    fontSize: 18,
    color: colors.border,
    marginTop: 4,
  },
  logList: {
    backgroundColor: colors.surface,
    borderRadius: 14,
    overflow: 'hidden',
  },
  logRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: spacing.sm + 4,
    paddingHorizontal: spacing.md,
    gap: spacing.sm,
  },
  logRowBorder: {
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  logIndex: {
    width: 24,
    fontSize: 12,
    color: colors.textMuted,
    textAlign: 'center',
  },
  resultBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  resultText: {
    fontSize: 13,
    fontWeight: '600',
  },
  zoneBadge: {
    flex: 1,
    backgroundColor: colors.surfaceElevated,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 5,
    alignSelf: 'center',
  },
  zoneBadgeText: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '500',
  },
  logTime: {
    fontSize: 12,
    color: colors.textMuted,
    width: 40,
    textAlign: 'right',
  },
});
