import { useEffect, useState, type ReactNode, type RefObject } from 'react';
import {
  Modal,
  Pressable,
  Text,
  useWindowDimensions,
  View,
  type LayoutRectangle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors } from '../theme/colors';

type Props = {
  visible: boolean;
  targetRef: RefObject<View | null>;
  title: string;
  body: string;
  dismissLabel: string;
  targetBackgroundColor: string;
  targetContent: ReactNode;
  onPressTarget: () => void;
  onDismiss: () => void;
};

const TARGET_PAD = 7;
const CARD_HEIGHT = 128;

export function CoachMark({
  visible,
  targetRef,
  title,
  body,
  dismissLabel,
  targetBackgroundColor,
  targetContent,
  onPressTarget,
  onDismiss,
}: Props) {
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const [target, setTarget] = useState<LayoutRectangle | null>(null);

  useEffect(() => {
    if (!visible) {
      setTarget(null);
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      targetRef.current?.measureInWindow((x, y, width, height) => {
        if (!cancelled && width > 0 && height > 0) setTarget({ x, y, width, height });
      });
    }, 120);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [screenHeight, screenWidth, targetRef, visible]);

  if (!visible || !target) return null;

  const hole = {
    x: Math.max(0, target.x - TARGET_PAD),
    y: Math.max(0, target.y - TARGET_PAD),
    width: Math.min(screenWidth, target.width + TARGET_PAD * 2),
    height: target.height + TARGET_PAD * 2,
  };
  const cardWidth = Math.min(320, screenWidth - 32);
  const cardLeft = Math.max(16, Math.min(screenWidth - cardWidth - 16, target.x + target.width / 2 - cardWidth / 2));
  const roomBelow = screenHeight - (hole.y + hole.height) - insets.bottom;
  const showBelow = roomBelow >= CARD_HEIGHT + 24;
  const holeRadius = Math.min(hole.width, hole.height) / 2;
  const cardTop = showBelow
    ? hole.y + hole.height + 14
    : Math.max(insets.top + 12, hole.y - CARD_HEIGHT - 14);

  return (
    <Modal transparent visible statusBarTranslucent animationType="fade" onRequestClose={onDismiss}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.58)' }} accessibilityViewIsModal>
        <View
          pointerEvents="none"
          style={{
            position: 'absolute',
            left: target.x - TARGET_PAD,
            top: target.y - TARGET_PAD,
            width: target.width + TARGET_PAD * 2,
            height: target.height + TARGET_PAD * 2,
            borderWidth: 3,
            borderRadius: holeRadius,
            borderColor: '#FFF',
            shadowColor: '#FFF',
            shadowOpacity: 0.65,
            shadowRadius: 10,
          }}
        />

        <Pressable
          onPress={onPressTarget}
          accessibilityRole="button"
          accessibilityLabel={`${title}. ${body}`}
          style={{
            position: 'absolute',
            left: target.x,
            top: target.y,
            width: target.width,
            height: target.height,
            borderRadius: Math.min(target.width, target.height) / 2,
            backgroundColor: targetBackgroundColor,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {targetContent}
        </Pressable>

        <View
          style={{
            position: 'absolute',
            left: cardLeft,
            top: cardTop,
            width: cardWidth,
            minHeight: CARD_HEIGHT,
            borderRadius: 20,
            backgroundColor: colors.white,
            paddingHorizontal: 18,
            paddingVertical: 16,
            shadowColor: '#000',
            shadowOpacity: 0.2,
            shadowRadius: 16,
            shadowOffset: { width: 0, height: 6 },
          }}
        >
          <Text style={{ color: colors.ink, fontSize: 18, lineHeight: 24, fontWeight: '800' }}>{title}</Text>
          <Text style={{ color: colors.subtle, fontSize: 14, lineHeight: 20, marginTop: 4 }}>{body}</Text>
          <Pressable onPress={onDismiss} hitSlop={8} style={{ alignSelf: 'flex-end', marginTop: 10 }}>
            <Text style={{ color: colors.primary, fontSize: 14, fontWeight: '700' }}>{dismissLabel}</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}
