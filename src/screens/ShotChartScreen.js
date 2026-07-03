import {
  View,
  Text,
  StyleSheet,
  ScrollView,
  SafeAreaView,
  useWindowDimensions,
} from 'react-native';
import { useState, useCallback } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Svg, { Circle, Line, Path, Rect } from 'react-native-svg';
import { colors, spacing } from '../theme';

// ── Half-court geometry (6 px = 1 ft, baseline at top) ───────────────────────
const VW  = 340;
const VH  = 232;
const CL  = 20;
const CR  = 320;
const CX  = 170;
const BLY = 18;
const S   = 6;

const BKY  = BLY  + 5.25 * S;
const FTY  = BKY  + 15   * S;
const KL   = CX   -  8   * S;
const KR   = CX   +  8   * S;
const FTR  = 6    * S;
const RAR  = 4    * S;
const TPR  = 23.75 * S;
const TPL  = CL   +  3   * S;
const TPRX = CR   -  3   * S;
const TPAY = BKY + Math.sqrt(TPR ** 2 - (CX - TPL) ** 2);

const LC = '#404040';
const LW = 1.5;

// Zone overlay regions (semi-transparent fills keyed to zone names)
const ZONE_RECTS = {
  Paint:  { x: KL,   y: BLY,       w: KR - KL,      h: FTY - BLY },
  Left:   { x: CL,   y: BLY,       w: KL - CL,      h: FTY - BLY },
  Right:  { x: KR,   y: BLY,       w: CR - KR,       h: FTY - BLY },
  FT:     { x: KL,   y: FTY - 18,  w: KR - KL,       h: 36        },
  Mid:    { x: KL,   y: FTY,       w: KR - KL,       h: VH - FTY  },
  '3PT':  { x: CL,   y: FTY,       w: CR - CL,       h: VH - FTY  },
};

// Label anchor points for each zone on the court
const ZONE_LABELS = {
  Paint: { x: CX,  y: 94  },
  Left:  { x: 50,  y: 94  },
  Right: { x: 290, y: 94  },
  FT:    { x: CX,  y: FTY + 4 },
  Mid:   { x: CX,  y: FTY + 28 },
  '3PT': { x: CX,  y: 212 },
};

const ZONES = ['Left', 'Paint', 'Right', 'Mid', 'FT', '3PT'];

function zoneColor(pct, opacity) {
  if (pct === null) return `rgba(255,255,255,0)`;
  if (pct >= 50) return `rgba(74,222,128,${opacity})`;
  if (pct >= 35) return `rgba(245,166,35,${opacity})`;
  return `rgba(248,113,113,${opacity})`;
}

function zoneTextColor(pct) {
  if (pct === null) return colors.textMuted;
  if (pct >= 50) return colors.make;
  if (pct >= 35) return colors.accent;
  return colors.miss;
}

function getStats(allShots) {
  const byZone = {};
  for (const z of ZONES) {
    const zs = allShots.filter(s => s.zone === z);
    byZone[z] = {
      makes: zs.filter(s => s.result === 'Make').length,
      total: zs.length,
      pct: zs.length > 0 ? Math.round((zs.filter(s => s.result === 'Make').length / zs.length) * 100) : null,
    };
  }
  return byZone;
}

function Court({ width, zoneStats }) {
  const height = width * (VH / VW);

  return (
    <Svg width={width} height={height} viewBox={`0 0 ${VW} ${VH}`}>
      {/* Court surface */}
      <Rect x={CL} y={BLY} width={CR - CL} height={VH - BLY} fill="#161616" />

      {/* Zone heat overlays */}
      {ZONES.map(zone => {
        const r = ZONE_RECTS[zone];
        const { pct } = zoneStats[zone];
        if (pct === null) return null;
        return (
          <Rect
            key={zone}
            x={r.x} y={r.y} width={r.w} height={r.h}
            fill={zoneColor(pct, 0.18)}
          />
        );
      })}

      {/* Court lines */}
      <Line x1={CL} y1={BLY} x2={CR} y2={BLY} stroke={LC} strokeWidth={LW} />
      <Line x1={CL} y1={BLY} x2={CL} y2={VH}  stroke={LC} strokeWidth={LW} />
      <Line x1={CR} y1={BLY} x2={CR} y2={VH}  stroke={LC} strokeWidth={LW} />
      <Rect x={KL} y={BLY} width={KR - KL} height={FTY - BLY}
        fill="none" stroke={LC} strokeWidth={LW} />
      <Path
        d={`M ${CX - FTR} ${FTY} A ${FTR} ${FTR} 0 0 1 ${CX + FTR} ${FTY}`}
        fill="none" stroke={LC} strokeWidth={LW} strokeDasharray="4 3"
      />
      <Path
        d={`M ${CX - FTR} ${FTY} A ${FTR} ${FTR} 0 0 0 ${CX + FTR} ${FTY}`}
        fill="none" stroke={LC} strokeWidth={LW}
      />
      <Path
        d={`M ${CX - RAR} ${BKY} A ${RAR} ${RAR} 0 0 0 ${CX + RAR} ${BKY}`}
        fill="none" stroke={LC} strokeWidth={LW}
      />
      <Path
        d={`M ${TPL} ${BLY} L ${TPL} ${TPAY} A ${TPR} ${TPR} 0 0 0 ${TPRX} ${TPAY} L ${TPRX} ${BLY}`}
        fill="none" stroke={LC} strokeWidth={LW}
      />

      {/* Hoop */}
      <Line
        x1={CX - 18} y1={BLY + 4 * S - 4}
        x2={CX + 18} y2={BLY + 4 * S - 4}
        stroke="#555" strokeWidth={3} strokeLinecap="round"
      />
      <Circle cx={CX} cy={BKY} r={9} fill="none" stroke="#C06030" strokeWidth={1.5} />
    </Svg>
  );
}

export default function ShotChartScreen() {
  const { width: screenWidth } = useWindowDimensions();
  const courtWidth = screenWidth - spacing.lg * 2;
  const [allShots, setAllShots] = useState(null);
  const [sessionCount, setSessionCount] = useState(0);

  useFocusEffect(
    useCallback(() => {
      AsyncStorage.getItem('sessions').then(raw => {
        const sessions = raw ? JSON.parse(raw) : [];
        const shots = sessions.flatMap(s => s.shotLog ?? []);
        setAllShots(shots);
        setSessionCount(sessions.length);
      });
    }, [])
  );

  if (allShots === null) {
    return <SafeAreaView style={styles.container} />;
  }

  const total = allShots.length;
  const makes = allShots.filter(s => s.result === 'Make').length;
  const accuracy = total > 0 ? Math.round((makes / total) * 100) : 0;
  const pctColor = total === 0 ? colors.text : accuracy >= 50 ? colors.make : accuracy >= 35 ? colors.accent : colors.miss;
  const zoneStats = getStats(allShots);
  const hasZoneData = allShots.some(s => s.zone);

  const isEmpty = total === 0;

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Text style={styles.title}>Shot Chart</Text>

        {/* Stats */}
        <View style={styles.statsRow}>
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{total}</Text>
            <Text style={styles.statLabel}>Shots</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={[styles.statValue, { color: pctColor }]}>
              {total > 0 ? `${accuracy}%` : '—'}
            </Text>
            <Text style={styles.statLabel}>Accuracy</Text>
          </View>
          <View style={styles.statDivider} />
          <View style={styles.statBox}>
            <Text style={styles.statValue}>{sessionCount}</Text>
            <Text style={styles.statLabel}>Sessions</Text>
          </View>
        </View>

        {/* Court */}
        <View style={styles.courtWrapper}>
          <Court width={courtWidth} zoneStats={zoneStats} />
          {isEmpty && (
            <View style={styles.courtOverlay}>
              <Text style={styles.courtEmptyText}>No shot data yet</Text>
              <Text style={styles.courtEmptySubtext}>Complete sessions to see your chart</Text>
            </View>
          )}
        </View>

        {/* Zone grid */}
        {hasZoneData && (
          <>
            <Text style={styles.sectionLabel}>By Zone</Text>
            <View style={styles.zoneGrid}>
              {ZONES.map(zone => {
                const { makes: zm, total: zt, pct } = zoneStats[zone];
                return (
                  <View key={zone} style={styles.zoneCell}>
                    <View style={[styles.zoneDot, { backgroundColor: zoneColor(pct, 0.8) }]} />
                    <Text style={styles.zoneName}>{zone}</Text>
                    {pct !== null ? (
                      <>
                        <Text style={[styles.zonePct, { color: zoneTextColor(pct) }]}>
                          {pct}%
                        </Text>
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

        {/* Legend */}
        {!isEmpty && (
          <View style={styles.legend}>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: colors.make + '88' }]} />
              <Text style={styles.legendLabel}>≥ 50%</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: colors.accent + '88' }]} />
              <Text style={styles.legendLabel}>35–49%</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendDot, { backgroundColor: colors.miss + '88' }]} />
              <Text style={styles.legendLabel}>{'< 35%'}</Text>
            </View>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container:   { flex: 1, backgroundColor: colors.bg },
  scroll:      { padding: spacing.lg, paddingBottom: 48 },
  title:       { fontSize: 20, fontWeight: '700', color: colors.text, marginBottom: spacing.lg },
  statsRow: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderRadius: 14,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.sm,
    marginBottom: spacing.lg,
  },
  statBox:     { flex: 1, alignItems: 'center' },
  statDivider: { width: 1, backgroundColor: colors.border, marginVertical: 4 },
  statValue:   { fontSize: 28, fontWeight: '700', color: colors.text },
  statLabel:   { fontSize: 11, color: colors.textMuted, marginTop: 2, textTransform: 'uppercase', letterSpacing: 0.5 },
  courtWrapper: {
    borderRadius: 14,
    overflow: 'hidden',
    marginBottom: spacing.lg,
    backgroundColor: '#161616',
  },
  courtOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
  },
  courtEmptyText: {
    color: colors.textMuted,
    fontSize: 15,
    fontWeight: '600',
  },
  courtEmptySubtext: {
    color: colors.textMuted,
    fontSize: 12,
    opacity: 0.6,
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
  zoneDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginBottom: 2,
  },
  zoneName: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  zonePct:  { fontSize: 22, fontWeight: '700' },
  zoneFrac: { fontSize: 11, color: colors.textMuted },
  zoneEmpty: { fontSize: 18, color: colors.border, marginTop: 4 },
  legend: {
    flexDirection: 'row',
    justifyContent: 'center',
    gap: spacing.lg,
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendDot:  { width: 12, height: 12, borderRadius: 3 },
  legendLabel: { color: colors.textMuted, fontSize: 12 },
});
