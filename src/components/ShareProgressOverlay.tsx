import { Ionicons } from '@expo/vector-icons';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Animated, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { triggerContinue, useShareProgress } from '../store/AppStore';
import { colors, fonts } from '../theme/colors';

/** Global share-import progress that starts expanded and can be minimized. */
export function ShareProgressOverlay() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { queueProgress, queueRemaining, toastMessage } = useShareProgress();
  const [expanded, setExpanded] = useState(true);
  const previousProgress = useRef(queueProgress);
  const toastOpacity = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (previousProgress.current == null && queueProgress != null) setExpanded(true);
    previousProgress.current = queueProgress;
  }, [queueProgress]);

  useEffect(() => {
    if (!toastMessage) {
      toastOpacity.setValue(0);
      return;
    }
    Animated.timing(toastOpacity, { toValue: 1, duration: 180, useNativeDriver: true }).start();
    const timer = setTimeout(() => {
      Animated.timing(toastOpacity, { toValue: 0, duration: 260, useNativeDriver: true }).start();
    }, 2200);
    return () => clearTimeout(timer);
  }, [toastMessage, toastOpacity]);

  if (queueProgress == null && queueRemaining === 0 && toastMessage == null) return null;

  if (queueProgress != null && expanded) {
    return (
      <View style={[StyleSheet.absoluteFill, styles.fullscreen]} pointerEvents="auto">
        <View
          style={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            paddingTop: insets.top + 24,
            paddingBottom: insets.bottom + 24,
            paddingHorizontal: 32,
          }}
        >
          <View style={styles.pinCircle}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Ionicons name="location" size={34} color={colors.primary} style={{ position: 'absolute' }} />
          </View>
          <Text style={styles.fullscreenTitle}>
            {t('share.processing', { done: queueProgress.done, total: queueProgress.total })}
          </Text>
          {queueProgress.lastName ? (
            <Text numberOfLines={1} style={styles.fullscreenDetail}>{queueProgress.lastName}</Text>
          ) : null}
          <Text style={styles.pauseWarning}>{t('share.pauseWarning')}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded(false)}
            style={({ pressed }) => [styles.minimizeButton, { opacity: pressed ? 0.65 : 1 }]}
          >
            <Text style={styles.minimizeText}>{t('share.minimize')}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View pointerEvents="box-none" style={[styles.compactContainer, { top: insets.top + 56 }]}>
      {queueProgress != null ? (
        <View style={styles.status} pointerEvents="none">
          <ActivityIndicator size="small" color={colors.primary} />
          <View style={{ flex: 1 }}>
            <Text style={styles.statusTitle}>
              {t('share.processing', { done: queueProgress.done, total: queueProgress.total })}
            </Text>
            {queueProgress.lastName ? (
              <Text numberOfLines={1} style={styles.statusDetail}>{queueProgress.lastName}</Text>
            ) : null}
          </View>
        </View>
      ) : null}

      {queueProgress == null && queueRemaining > 0 ? (
        <View style={styles.status}>
          <Ionicons name="time-outline" size={18} color={colors.primary} />
          <Text numberOfLines={1} style={[styles.statusTitle, { flex: 1 }]}>
            {t('share.remaining', { count: queueRemaining })}
          </Text>
          <Pressable accessibilityRole="button" onPress={triggerContinue} hitSlop={8}>
            <Text style={styles.continueText}>{t('share.continue')}</Text>
          </Pressable>
        </View>
      ) : null}

      {toastMessage ? (
        <Animated.View pointerEvents="none" style={[styles.status, { opacity: toastOpacity }]}>
          <Ionicons name="checkmark-circle" size={18} color={colors.success} />
          <Text numberOfLines={2} style={[styles.statusTitle, { flex: 1 }]}>{toastMessage}</Text>
        </Animated.View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fullscreen: {
    zIndex: 9999,
    elevation: 9999,
    backgroundColor: 'rgba(250,247,242,0.98)',
  },
  pinCircle: {
    width: 92,
    height: 92,
    borderRadius: 46,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.primarySoft,
    marginBottom: 24,
  },
  fullscreenTitle: {
    fontFamily: fonts.serif,
    fontSize: 27,
    fontWeight: '700',
    color: colors.ink,
    textAlign: 'center',
  },
  fullscreenDetail: {
    marginTop: 8,
    maxWidth: 290,
    fontSize: 15,
    color: colors.subtle,
    textAlign: 'center',
  },
  pauseWarning: {
    marginTop: 20,
    maxWidth: 310,
    fontSize: 12,
    lineHeight: 18,
    color: colors.subtle,
    textAlign: 'center',
  },
  minimizeButton: {
    marginTop: 28,
    minHeight: 48,
    paddingHorizontal: 20,
    borderRadius: 24,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.hairline,
  },
  minimizeText: { fontSize: 15, fontWeight: '700', color: colors.ink },
  compactContainer: {
    position: 'absolute',
    left: 20,
    width: 220,
    zIndex: 9998,
    elevation: 9998,
    gap: 6,
  },
  status: {
    width: '100%',
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderRadius: 10,
    backgroundColor: colors.card,
    borderWidth: 1,
    borderColor: colors.hairline,
    shadowColor: '#000',
    shadowOpacity: 0.08,
    shadowRadius: 6,
    shadowOffset: { width: 0, height: 2 },
    elevation: 8,
    overflow: 'hidden',
  },
  statusTitle: { fontSize: 13, color: colors.ink },
  statusDetail: { marginTop: 2, fontSize: 11, color: colors.subtle },
  continueText: { fontSize: 13, fontWeight: '700', color: colors.primary },
});
