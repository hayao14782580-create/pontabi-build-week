import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { colors } from '../theme/colors';

// Flat bottom bar: 保存 / 予定. Adding spots lives in the Saved screen's FAB.
const TABS: { name: string; labelKey: string; icon: keyof typeof Ionicons.glyphMap; iconOutline: keyof typeof Ionicons.glyphMap }[] = [
  { name: 'index', labelKey: 'tabs.saved', icon: 'bookmark', iconOutline: 'bookmark-outline' },
  { name: 'trips', labelKey: 'tabs.trips', icon: 'calendar', iconOutline: 'calendar-outline' },
];

type TabBarProps = {
  state: { index: number; routes: { name: string }[] };
  navigation: { navigate: (name: never) => void };
};

export function FloatingTabBar({ state, navigation }: TabBarProps) {
  const { t } = useTranslation();
  const current = state.routes[state.index]?.name;

  return (
    <View style={{ backgroundColor: colors.white, borderTopWidth: 1, borderTopColor: colors.hairline }}>
      <SafeAreaView edges={['bottom']}>
        <View className="flex-row" style={{ paddingTop: 8 }}>
          {TABS.map((tab) => {
            const active = current === tab.name;
            const tint = active ? colors.primary : colors.subtle;
            return (
              <Pressable
                key={tab.name}
                onPress={() => navigation.navigate(tab.name as never)}
                className="flex-1 items-center justify-center"
                style={{ paddingBottom: 4 }}
              >
                <Ionicons name={active ? tab.icon : tab.iconOutline} size={24} color={tint} />
                <Text className="mt-0.5 text-[11px]" style={{ color: tint, fontWeight: active ? '700' : '500' }}>
                  {t(tab.labelKey)}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </SafeAreaView>
    </View>
  );
}
