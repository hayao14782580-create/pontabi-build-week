import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter, type Href } from 'expo-router';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useApp } from '../src/store/AppStore';
import { colors } from '../src/theme/colors';

type Quest = {
  icon: keyof typeof Ionicons.glyphMap;
  tint: string;
  bg: string;
  titleKey: string;
  subKey: string;
  route: Href;
  primary?: boolean;
};

// Each quest links to the specific import method it describes (no more "every
// row opens the same screen"). Completion is derived from real store data in
// the component below.
const QUESTS: Quest[] = [
  { icon: 'rocket', tint: '#2E6BFF', bg: '#E8F0FF', titleKey: 'quests.q1Title', subKey: 'quests.q1Sub', route: '/import-guide', primary: true },
  { icon: 'link', tint: '#475569', bg: '#EEF2F7', titleKey: 'quests.q3Title', subKey: 'quests.q3Sub', route: '/import?mode=url' },
  { icon: 'document-text', tint: '#EA8C00', bg: '#FFF1DD', titleKey: 'quests.q4Title', subKey: 'quests.q4Sub', route: '/import?mode=notes' },
  { icon: 'image', tint: '#3AA0FF', bg: '#E3F1FF', titleKey: 'quests.q5Title', subKey: 'quests.q5Sub', route: '/import?mode=screenshots' },
  { icon: 'briefcase', tint: '#B45309', bg: '#FEF3C7', titleKey: 'quests.q6Title', subKey: 'quests.q6Sub', route: '/trip/new' },
];

export default function Quests() {
  const router = useRouter();
  const { t } = useTranslation();
  const { savedSpotIds, spots, trips, lists } = useApp();

  // Completion flags per quest, keyed by title. Derived from real store state.
  // Note: Spot.savedFrom only records the SNS bucket (instagram/tiktok/link),
  // so notes/screenshots imports can't be told apart at the spot level — those
  // quests fall back to engagement proxies (bulk saves / a created list).
  const done = useMemo<Record<string, boolean>>(() => {
    const savedSources = new Set(
      spots.filter((s) => savedSpotIds.includes(s.id)).map((s) => s.savedFrom as string),
    );
    return {
      'quests.q1Title': savedSpotIds.length > 0,
      'quests.q3Title': savedSources.has('link'),
      'quests.q4Title': savedSpotIds.length >= 3,
      'quests.q5Title': lists.length > 0,
      'quests.q6Title': trips.length > 0,
    };
  }, [savedSpotIds, spots, trips, lists]);

  const completedCount = QUESTS.filter((q) => done[q.titleKey]).length;

  return (
    <View className="flex-1 bg-base">
      <LinearGradient
        colors={['#EAF4FF', '#F4F8FF']}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 360 }}
      />
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View className="mb-2 items-center pt-2">
          <View className="h-1 w-10 rounded-full bg-hairline" />
        </View>

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 16 }}>
          <Text className="text-center text-[24px] font-extrabold text-primary">{t('quests.welcome')}</Text>

          <View className="items-center">
            <Image
              source={require('../assets/illustrations/globe.png')}
              style={{ width: 260, height: 200 }}
              resizeMode="contain"
            />
          </View>

          <Text className="px-6 text-center text-[30px] font-extrabold leading-tight text-ink">
            {t('quests.letsSave')}
          </Text>
          <Text className="mt-2 px-8 text-center text-[16px] text-subtle">{t('quests.complete')}</Text>

          <View className="mx-5 my-5 h-[1px] bg-hairline" />

          <View className="flex-row items-center justify-between px-5">
            <Text className="text-[16px] font-medium text-subtle">{t('quests.progress')}</Text>
            <View className="rounded-full bg-card px-3 py-1" style={{ borderWidth: 1, borderColor: colors.hairline }}>
              <Text className="text-[14px] font-semibold text-subtle">{completedCount} / {QUESTS.length}</Text>
            </View>
          </View>

          <View className="mt-3 px-5">
            {QUESTS.map((q) => {
              const isDone = done[q.titleKey];
              return (
                <Pressable
                  key={q.titleKey}
                  onPress={() => router.push(q.route)}
                  accessibilityRole="button"
                  accessibilityLabel={t(q.titleKey)}
                  hitSlop={4}
                  className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
                  style={{
                    borderRadius: 18,
                    borderWidth: q.primary && !isDone ? 2 : 1,
                    borderColor: isDone ? colors.primary : q.primary ? colors.primary : colors.hairline,
                    opacity: isDone ? 0.65 : 1,
                  }}
                >
                  <View className="h-12 w-12 items-center justify-center rounded-xl2" style={{ borderRadius: 14, backgroundColor: q.bg }}>
                    <Ionicons name={q.icon} size={22} color={q.tint} />
                  </View>
                  <View className="ml-3 flex-1">
                    <Text className="text-[16px] font-bold text-ink">{t(q.titleKey)}</Text>
                    <Text className="mt-0.5 text-[13px] text-subtle">{t(q.subKey)}</Text>
                  </View>
                  {isDone ? (
                    <Ionicons name="checkmark-circle" size={26} color={colors.primary} />
                  ) : (
                    <Ionicons name="chevron-forward" size={20} color={colors.hairline} />
                  )}
                </Pressable>
              );
            })}
          </View>
        </ScrollView>

        <View className="items-center px-5 pb-2 pt-1">
          <Pressable
            onPress={() => router.replace('/(tabs)')}
            accessibilityRole="button"
            accessibilityLabel={t('quests.skip')}
            hitSlop={8}
            className="h-[52px] items-center justify-center bg-card px-10"
            style={{
              borderRadius: 999,
              shadowColor: '#000',
              shadowOpacity: 0.1,
              shadowRadius: 12,
              shadowOffset: { width: 0, height: 4 },
            }}
          >
            <Text className="text-[16px] font-semibold text-ink">{t('quests.skip')}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </View>
  );
}
