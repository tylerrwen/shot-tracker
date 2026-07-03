import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  SafeAreaView,
} from 'react-native';
import { useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { colors, spacing } from '../theme';

const LEVELS = [
  { id: 'recreational', label: 'Recreational', desc: 'Playing for fun' },
  { id: 'competitive', label: 'Competitive', desc: 'Training to improve' },
];

export default function OnboardingScreen({ navigation }) {
  const [selected, setSelected] = useState(null);

  const handleContinue = async () => {
    await AsyncStorage.setItem('onboarded', 'true');
    navigation.replace('Main');
  };

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.content}>
        <Text style={styles.title}>Shot Tracker</Text>
        <Text style={styles.subtitle}>
          Align your camera to the hoop and track your shooting automatically.
        </Text>

        {/* Camera alignment guide */}
        <View style={styles.cameraGuide}>
          <View style={[styles.corner, styles.topLeft]} />
          <View style={[styles.corner, styles.topRight]} />
          <View style={[styles.corner, styles.bottomLeft]} />
          <View style={[styles.corner, styles.bottomRight]} />
          <View style={styles.cameraContent}>
            <Ionicons name="camera-outline" size={44} color={colors.textMuted} />
            <Text style={styles.cameraText}>Position the hoop in frame</Text>
            <Text style={styles.cameraSubtext}>Keep the basket centered and visible</Text>
          </View>
        </View>

        {/* Skill level */}
        <Text style={styles.sectionLabel}>Skill Level</Text>
        <View style={styles.levelRow}>
          {LEVELS.map(level => (
            <TouchableOpacity
              key={level.id}
              style={[
                styles.levelCard,
                selected === level.id && styles.levelCardSelected,
              ]}
              onPress={() => setSelected(level.id)}
              activeOpacity={0.7}
            >
              <Text
                style={[
                  styles.levelLabel,
                  selected === level.id && styles.levelLabelSelected,
                ]}
              >
                {level.label}
              </Text>
              <Text style={styles.levelDesc}>{level.desc}</Text>
              {selected === level.id && (
                <Ionicons
                  name="checkmark-circle"
                  size={16}
                  color={colors.accent}
                  style={styles.levelCheck}
                />
              )}
            </TouchableOpacity>
          ))}
        </View>

        <View style={styles.spacer} />

        <TouchableOpacity
          style={[styles.button, !selected && styles.buttonDisabled]}
          onPress={handleContinue}
          disabled={!selected}
          activeOpacity={0.8}
        >
          <Text style={styles.buttonText}>Get Started</Text>
          <Ionicons name="arrow-forward" size={18} color="#000" />
        </TouchableOpacity>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  content: {
    flex: 1,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.xl,
    paddingBottom: spacing.lg,
  },
  title: {
    fontSize: 30,
    fontWeight: '700',
    color: colors.text,
    letterSpacing: -0.5,
  },
  subtitle: {
    fontSize: 15,
    color: colors.textMuted,
    marginTop: spacing.sm,
    marginBottom: spacing.xl,
    lineHeight: 22,
  },
  cameraGuide: {
    width: '100%',
    aspectRatio: 4 / 3,
    backgroundColor: colors.surface,
    borderRadius: 14,
    position: 'relative',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.xl,
  },
  corner: {
    position: 'absolute',
    width: 22,
    height: 22,
    borderColor: colors.accent,
    borderWidth: 2.5,
  },
  topLeft: {
    top: 14,
    left: 14,
    borderRightWidth: 0,
    borderBottomWidth: 0,
    borderTopLeftRadius: 3,
  },
  topRight: {
    top: 14,
    right: 14,
    borderLeftWidth: 0,
    borderBottomWidth: 0,
    borderTopRightRadius: 3,
  },
  bottomLeft: {
    bottom: 14,
    left: 14,
    borderRightWidth: 0,
    borderTopWidth: 0,
    borderBottomLeftRadius: 3,
  },
  bottomRight: {
    bottom: 14,
    right: 14,
    borderLeftWidth: 0,
    borderTopWidth: 0,
    borderBottomRightRadius: 3,
  },
  cameraContent: {
    alignItems: 'center',
    gap: 6,
  },
  cameraText: {
    color: colors.textMuted,
    fontSize: 14,
    fontWeight: '500',
  },
  cameraSubtext: {
    color: colors.textMuted,
    fontSize: 12,
    opacity: 0.7,
  },
  sectionLabel: {
    fontSize: 12,
    color: colors.textMuted,
    fontWeight: '600',
    letterSpacing: 1,
    textTransform: 'uppercase',
    marginBottom: spacing.sm,
  },
  levelRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  levelCard: {
    flex: 1,
    backgroundColor: colors.surface,
    borderRadius: 12,
    padding: spacing.md,
    borderWidth: 1.5,
    borderColor: colors.border,
  },
  levelCardSelected: {
    borderColor: colors.accent,
    backgroundColor: colors.surfaceElevated,
  },
  levelLabel: {
    fontSize: 15,
    fontWeight: '600',
    color: colors.text,
    marginBottom: 3,
  },
  levelLabelSelected: {
    color: colors.accent,
  },
  levelDesc: {
    fontSize: 12,
    color: colors.textMuted,
  },
  levelCheck: {
    position: 'absolute',
    top: spacing.sm,
    right: spacing.sm,
  },
  spacer: {
    flex: 1,
  },
  button: {
    backgroundColor: colors.accent,
    borderRadius: 12,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  buttonDisabled: {
    opacity: 0.35,
  },
  buttonText: {
    color: '#000',
    fontWeight: '700',
    fontSize: 16,
  },
});
