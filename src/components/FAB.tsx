import { Ionicons } from '@expo/vector-icons';
import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Dimensions, Pressable, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import Animated, {
  FadeIn,
  FadeOut,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useFirstRunCoachMark } from '../lib/firstRunCoachMarks';
import { colors } from '../theme/colors';
import { CoachMark } from './CoachMark';

const { width: SCREEN_W } = Dimensions.get('window');

type FabItem = {
  icon: keyof typeof Ionicons.glyphMap;
  label: string;
  tint: string;
  bg: string;
  onPress: () => void;
};

export function FAB({ coachEnabled = true }: { coachEnabled?: boolean }) {
  const { t } = useTranslation();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const [open, setOpen] = useState(false);
  const coachTargetRef = useRef<View>(null);
  const coach = useFirstRunCoachMark('place-add', coachEnabled);
  const rotation = useSharedValue(0);

  const toggle = useCallback(() => {
    setOpen((v) => {
      rotation.value = withTiming(!v ? 45 : 0, { duration: 200 });
      return !v;
    });
  }, [rotation]);

  const close = useCallback(() => {
    setOpen(false);
    rotation.value = withTiming(0, { duration: 200 });
  }, [rotation]);

  const items: FabItem[] = [
    {
      icon: 'search-outline',
      label: t('import.menu.search'),
      tint: '#2563EB',
      bg: '#DBEAFE',
      onPress: () => { close(); router.push('/import?mode=search'); },
    },
    {
      icon: 'images-outline',
      label: t('import.menu.screenshots'),
      tint: '#DB2777',
      bg: '#FCE7F3',
      onPress: () => { close(); router.push('/import?mode=screenshots'); },
    },
    {
      icon: 'document-text-outline',
      label: t('import.menu.notes'),
      tint: '#059669',
      bg: '#D1FAE5',
      onPress: () => { close(); router.push('/import?mode=notes'); },
    },
    {
      icon: 'share-social-outline',
      label: 'SNS',
      tint: '#FFF',
      bg: colors.primary,
      onPress: () => { close(); router.push('/import-guide'); },
    },
  ];

  const plusStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${rotation.value}deg` }],
  }));

  // FAB button position — bottom:0 = top of tab bar in tab content area
  const FAB_RIGHT = 16;
  const FAB_BOTTOM = 12;
  const FAB_SIZE = 56;

  // Black quarter-circle: center at screen bottom-right corner
  // Only the top-left quarter is visible on screen
  const BG_RADIUS = 280;

  // Arc items: pivot from screen bottom-right corner
  const ARC_RADIUS = 160;

  return (
    <>
      {/* Dim overlay behind everything */}
      {open && (
        <Pressable
          onPress={close}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        >
          <Animated.View
            entering={FadeIn.duration(200)}
            exiting={FadeOut.duration(200)}
            style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.3)' }}
          />
        </Pressable>
      )}

      {/* Quarter-circle dark background: circle centered at screen bottom-right corner */}
      {open && (
        <Animated.View
          entering={FadeIn.duration(200)}
          exiting={FadeOut.duration(200)}
          style={{
            position: 'absolute',
            right: -BG_RADIUS,
            bottom: -BG_RADIUS,
            width: BG_RADIUS * 2,
            height: BG_RADIUS * 2,
            borderRadius: BG_RADIUS,
            backgroundColor: 'rgba(0,0,0,0.8)',
          }}
        />
      )}

      {/* FAB items along arc from screen bottom-right corner */}
      {open && items.map((item, i) => {
        // Arc from nearly straight up to nearly straight left
        // Spread across 80° (5° to 85°) to avoid edge clipping
        const startAngle = 15 * (Math.PI / 180);
        const endAngle = 80 * (Math.PI / 180);
        const angle = startAngle + (i / (items.length - 1)) * (endAngle - startAngle);

        const itemRight = Math.sin(angle) * ARC_RADIUS - 22;
        const itemBottom = Math.cos(angle) * ARC_RADIUS - 22;

        // Label position: i=0 (top) above button, rest left of button
        const labelStyle = i === 0
          ? { position: 'absolute' as const, bottom: 54, right: 16, width: 140, textAlign: 'right' as const }
          : i === 1
            ? { position: 'absolute' as const, bottom: 28, right: 56, width: 140, textAlign: 'right' as const }
            : { position: 'absolute' as const, bottom: 14, right: 56, width: 140, textAlign: 'right' as const };

        return (
          <Animated.View
            key={item.label}
            entering={FadeIn.delay(i * 60).duration(200)}
            exiting={FadeOut.duration(150)}
            style={{
              position: 'absolute',
              right: itemRight,
              bottom: itemBottom,
            }}
          >
            <Pressable
              onPress={item.onPress}
              style={{
                width: 48,
                height: 48,
                borderRadius: 24,
                backgroundColor: item.bg,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Ionicons name={item.icon} size={22} color={item.tint} />
            </Pressable>
            <Text
              style={{
                fontSize: 12,
                fontWeight: '700',
                color: '#FFF',
                ...labelStyle,
              }}
              numberOfLines={1}
            >
              {item.label}
            </Text>
          </Animated.View>
        );
      })}

      {/* Main FAB button — zIndex ensures it's above the black circle */}
      <Pressable
        ref={coachTargetRef}
        onPress={toggle}
        style={{
          position: 'absolute',
          right: FAB_RIGHT,
          bottom: FAB_BOTTOM,
          width: FAB_SIZE,
          height: FAB_SIZE,
          borderRadius: FAB_SIZE / 2,
          backgroundColor: open ? colors.ink : colors.primary,
          alignItems: 'center',
          justifyContent: 'center',
          shadowColor: '#000',
          shadowOpacity: 0.25,
          shadowRadius: 8,
          shadowOffset: { width: 0, height: 4 },
          zIndex: 10,
        }}
      >
        <Animated.View style={plusStyle}>
          <Ionicons name={open ? 'close' : 'add'} size={30} color="#FFF" />
        </Animated.View>
      </Pressable>

      <CoachMark
        visible={coach.visible && !open}
        targetRef={coachTargetRef}
        title={t('coachMarks.placeTitle')}
        body={t('coachMarks.placeBody')}
        dismissLabel={t('common.ok')}
        targetBackgroundColor={colors.primary}
        targetContent={<Ionicons name="add" size={30} color="#FFF" />}
        onDismiss={coach.dismiss}
        onPressTarget={() => {
          coach.dismiss();
          toggle();
        }}
      />
    </>
  );
}
