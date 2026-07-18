import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';

import { colors } from '../theme/colors';

// Pin positions on the map image (~280×200 visible area), shifted right-bottom
const PIN_POSITIONS = [
  { x: 55, y: 35 },
  { x: 220, y: 28 },
  { x: 140, y: 80 },
  { x: 235, y: 100 },
  { x: 70, y: 130 },
  { x: 190, y: 150 },
];

// Order in which pins connect (visual route)
const ROUTE_ORDER = [0, 2, 4, 5, 3, 1];

/**
 * Full-screen overlay showing animated map pins + route lines + progress bar.
 * Used during AI trip planning (onboarding demo & real trip creation).
 */
export function PlanningOverlay() {
  const { t } = useTranslation();
  const { width: screenW } = useWindowDimensions();
  const progress = useSharedValue(0);
  const [visiblePins, setVisiblePins] = useState(0);
  const [visibleLines, setVisibleLines] = useState(0);
  const [stepIdx, setStepIdx] = useState(0);

  const STEPS = [
    t('onboarding.planStep1'),
    t('onboarding.planStep2'),
    t('onboarding.planStep3'),
  ];

  useEffect(() => {
    // A compact but legible first-build sequence (~3s total).
    progress.value = withTiming(0.95, { duration: 2800, easing: Easing.out(Easing.cubic) });

    // Pins appear one by one.
    let pinCount = 0;
    const pinTimer = setInterval(() => {
      pinCount++;
      setVisiblePins(pinCount);
      if (pinCount >= PIN_POSITIONS.length) clearInterval(pinTimer);
    }, 300);

    let lineTimer: ReturnType<typeof setInterval> | null = null;
    // Lines follow the pins.
    const lineStart = setTimeout(() => {
      let lineCount = 0;
      lineTimer = setInterval(() => {
        lineCount++;
        setVisibleLines(lineCount);
        if (lineCount >= ROUTE_ORDER.length - 1 && lineTimer) clearInterval(lineTimer);
      }, 250);
    }, 900);

    const t1 = setTimeout(() => setStepIdx(1), 900);
    const t2 = setTimeout(() => setStepIdx(2), 1800);

    return () => {
      clearInterval(pinTimer);
      if (lineTimer) clearInterval(lineTimer);
      clearTimeout(lineStart);
      clearTimeout(t1);
      clearTimeout(t2);
    };
  }, [progress]);

  const barFullWidth = screenW - 120;
  const barStyle = useAnimatedStyle(() => ({
    width: progress.value * barFullWidth,
  }));

  return (
    <View
      style={[StyleSheet.absoluteFill, {
        backgroundColor: 'rgba(0,0,0,0.35)',
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 28,
      }]}
    >
      <Animated.View
        entering={FadeIn.duration(400)}
        style={{
          backgroundColor: 'rgba(255,255,255,0.88)',
          borderRadius: 24,
          paddingTop: 0,
          paddingBottom: 28,
          alignItems: 'center',
          width: '100%',
          overflow: 'hidden',
        }}
      >
        {/* Map background with pins + routes */}
        <View style={{ width: '100%', height: 200, position: 'relative' }}>
          <Image
            // eslint-disable-next-line @typescript-eslint/no-require-imports
            source={require('../../assets/illustrations/planning-map-bg.png')}
            style={{ width: '100%', height: '100%', opacity: 0.5 }}
            resizeMode="cover"
          />

          {/* Route lines on top of map */}
          {Array.from({ length: Math.min(visibleLines, ROUTE_ORDER.length - 1) }).map((_, i) => {
            const from = PIN_POSITIONS[ROUTE_ORDER[i]];
            const to = PIN_POSITIONS[ROUTE_ORDER[i + 1]];
            const dx = to.x - from.x;
            const dy = to.y - from.y;
            const len = Math.sqrt(dx * dx + dy * dy);
            const angle = Math.atan2(dy, dx) * (180 / Math.PI);
            return (
              <Animated.View
                key={`line-${i}`}
                entering={FadeIn.duration(300)}
                style={{
                  position: 'absolute',
                  left: from.x + 10,
                  top: from.y + 8,
                  width: len,
                  height: 3,
                  backgroundColor: colors.primary,
                  opacity: 0.5,
                  borderRadius: 1.5,
                  transform: [{ rotate: `${angle}deg` }],
                  transformOrigin: 'left center',
                }}
              />
            );
          })}

          {/* Pins — map pin shape, appear in route order 1→6 */}
          {ROUTE_ORDER.map((posIdx, routeIdx) => {
            if (routeIdx >= visiblePins) return null;
            const pos = PIN_POSITIONS[posIdx];
            return (
              <Animated.View
                key={`pin-${routeIdx}`}
                entering={FadeInDown.duration(400)}
                style={{
                  position: 'absolute',
                  left: pos.x - 2,
                  top: pos.y - 6,
                  alignItems: 'center',
                }}
              >
                {/* Pin head */}
                <View
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: 14,
                    backgroundColor: colors.primary,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderWidth: 2.5,
                    borderColor: '#FFF',
                    shadowColor: '#000',
                    shadowOpacity: 0.25,
                    shadowRadius: 4,
                    shadowOffset: { width: 0, height: 2 },
                  }}
                >
                  <Text style={{ color: '#FFF', fontSize: 12, fontWeight: '800' }}>
                    {routeIdx + 1}
                  </Text>
                </View>
                {/* Pin tail */}
                <View
                  style={{
                    width: 0,
                    height: 0,
                    marginTop: -2,
                    borderLeftWidth: 5,
                    borderRightWidth: 5,
                    borderTopWidth: 8,
                    borderLeftColor: 'transparent',
                    borderRightColor: 'transparent',
                    borderTopColor: colors.primary,
                  }}
                />
              </Animated.View>
            );
          })}
        </View>

        {/* Progress bar */}
        <View style={{ width: '100%', paddingHorizontal: 28, marginTop: 20 }}>
          <View style={{ width: '100%', height: 5, borderRadius: 2.5, backgroundColor: 'rgba(0,0,0,0.08)' }}>
            <Animated.View style={[{ height: 5, borderRadius: 2.5, backgroundColor: colors.primary }, barStyle]} />
          </View>
        </View>

        {/* Step text */}
        <Text style={{ marginTop: 14, fontSize: 15, fontWeight: '600', color: colors.ink }}>
          {STEPS[stepIdx]}
        </Text>
      </Animated.View>
    </View>
  );
}
