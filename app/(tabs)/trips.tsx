import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CoachMark } from '../../src/components/CoachMark';
import { AuthenticatedImage } from '../../src/components/AuthenticatedImage';
import { Wordmark } from '../../src/components/Wordmark';
import { GUIDE_TRIPS } from '../../src/data/trips';
import { useApp } from '../../src/store/AppStore';
import { useFirstRunCoachMark } from '../../src/lib/firstRunCoachMarks';
import { colors } from '../../src/theme/colors';

const GUIDES = GUIDE_TRIPS.map((g) => ({
  id: g.id,
  title: g.title,
  spots: g.days.reduce((n, d) => n + d.spotIds.length, 0),
  src: g.cover,
}));

export default function Trips() {
  const router = useRouter();
  const { t } = useTranslation();
  const { trips } = useApp();
  const tripCoachTargetRef = useRef<View>(null);
  const tripCoach = useFirstRunCoachMark('trip-create');

  const hasTrips = trips.length > 0;

  const Header = (
    <View className="flex-row items-center justify-between px-5 pt-2">
      <Wordmark size={26} color={colors.ink} />
      <Pressable
        onPress={() => router.push('/profile')}
        accessibilityRole="button"
        accessibilityLabel={t('profile.title')}
        hitSlop={8}
        className="h-9 w-9 items-center justify-center rounded-full bg-card"
        style={{ borderWidth: 1, borderColor: colors.hairline }}
      >
        <Ionicons name="person" size={18} color={colors.subtle} />
      </Pressable>
    </View>
  );

  const Guides = GUIDES.length > 0 ? (
    <View style={{ paddingBottom: 100 }}>
      <Text className="mb-3 px-5 text-[18px] font-bold text-subtle">{t('trips.guides')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 20, gap: 12 }}>
        {GUIDES.map((g) => (
          <Pressable key={g.id} onPress={() => router.push(`/trip/${g.id}`)} className="overflow-hidden" style={{ height: 150, width: 170, borderRadius: 18 }}>
            <Image source={g.src} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
            <LinearGradient
              colors={['transparent', 'rgba(0,0,0,0.6)']}
              style={{ position: 'absolute', left: 0, right: 0, bottom: 0, top: 0, justifyContent: 'flex-end', padding: 12 }}
            >
              <Text className="text-[16px] font-bold text-white">{g.title}</Text>
              <View className="mt-1 self-start rounded-full px-2 py-0.5" style={{ backgroundColor: 'rgba(255,255,255,0.25)' }}>
                <Text className="text-[11px] font-semibold text-white">{t('trips.spots', { count: g.spots })}</Text>
              </View>
            </LinearGradient>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  ) : null;

  if (!hasTrips) {
    return (
      <View className="flex-1 bg-base">
        <SafeAreaView className="flex-1" edges={['top']}>
          {Header}
          <View className="flex-1 items-center justify-center px-6">
            <View className="flex-row items-center">
              <Text className="text-[22px] font-extrabold text-ink">{t('trips.greatStart')}</Text>
              <Text className="ml-1 text-[20px]">📍</Text>
            </View>
            <Text className="mt-1 text-center text-[16px] text-subtle">{t('trips.planFirst')}</Text>

            <Image
              source={require('../../assets/illustrations/suitcase.png')}
              style={{ width: '100%', height: 200, marginTop: 8 }}
              resizeMode="contain"
            />

            <Pressable
              ref={tripCoachTargetRef}
              onPress={() => router.push('/trip/new')}
              accessibilityRole="button"
              accessibilityLabel={t('trips.planTrip')}
              hitSlop={8}
              className="mt-4 h-[52px] flex-row items-center justify-center bg-card px-7"
              style={{ borderRadius: 999, shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 12, shadowOffset: { width: 0, height: 4 } }}
            >
              <Ionicons name="sparkles" size={18} color={colors.primary} />
              <Text className="ml-2 text-[16px] font-bold text-ink">{t('trips.planTrip')}</Text>
            </Pressable>
          </View>
          {Guides}
        </SafeAreaView>
        <CoachMark
          visible={tripCoach.visible}
          targetRef={tripCoachTargetRef}
          title={t('coachMarks.tripTitle')}
          body={t('coachMarks.tripBody')}
          dismissLabel={t('common.ok')}
          targetBackgroundColor={colors.card}
          targetContent={(
            <View className="flex-row items-center justify-center">
              <Ionicons name="sparkles" size={18} color={colors.primary} />
              <Text className="ml-2 text-[16px] font-bold text-ink">{t('trips.planTrip')}</Text>
            </View>
          )}
          onDismiss={tripCoach.dismiss}
          onPressTarget={() => {
            tripCoach.dismiss();
            router.push('/trip/new');
          }}
        />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-base">
      <SafeAreaView className="flex-1" edges={['top']}>
        {Header}

        <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 110 }}>
          <View className="flex-row items-center justify-between px-5 pb-2 pt-4">
            <Text className="text-[24px] font-extrabold text-ink">{t('trips.yourTrips')}</Text>
            <Pressable
              ref={tripCoachTargetRef}
              onPress={() => router.push('/trip/new')}
              accessibilityRole="button"
              accessibilityLabel={t('trips.newTrip')}
              hitSlop={8}
              className="h-9 flex-row items-center rounded-full bg-ink px-3"
            >
              <Ionicons name="add" size={18} color="#FFF" />
              <Text className="ml-1 text-[14px] font-bold text-white">{t('trips.newTrip')}</Text>
            </Pressable>
          </View>

          <View className="px-5">
            {trips.map((trip) => {
              const total = trip.days.reduce((n, d) => n + d.spotIds.length, 0) + trip.unplanned.length;
              return (
                <Pressable
                  key={trip.id}
                  onPress={() => router.push(`/trip/${trip.id}`)}
                  className="mb-3 overflow-hidden rounded-xl2"
                  style={{ borderRadius: 18, height: 140 }}
                >
                  {typeof trip.cover === 'string' ? (
                    <AuthenticatedImage
                      uri={trip.cover}
                      style={{ width: '100%', height: '100%' }}
                      fallback={<View className="h-full w-full bg-primarySoft" />}
                    />
                  ) : (
                    <Image source={trip.cover} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
                  )}
                  <LinearGradient
                    colors={['transparent', 'rgba(0,0,0,0.65)']}
                    style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end', padding: 16 }}
                  >
                    <Text className="text-[20px] font-extrabold text-white">{trip.title}</Text>
                    <View className="mt-1 flex-row" style={{ gap: 6 }}>
                      <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: 'rgba(255,255,255,0.25)' }}>
                        <Text className="text-[12px] font-semibold text-white">{t('trip.days', { count: trip.days.length })}</Text>
                      </View>
                      <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: 'rgba(255,255,255,0.25)' }}>
                        <Text className="text-[12px] font-semibold text-white">{t('trip.spotsCount', { count: total })}</Text>
                      </View>
                    </View>
                  </LinearGradient>
                </Pressable>
              );
            })}
          </View>

          <View className="mt-2">{Guides}</View>
        </ScrollView>
      </SafeAreaView>
      <CoachMark
        visible={tripCoach.visible}
        targetRef={tripCoachTargetRef}
        title={t('coachMarks.tripTitle')}
        body={t('coachMarks.tripBody')}
        dismissLabel={t('common.ok')}
        targetBackgroundColor={colors.ink}
        targetContent={(
          <View className="flex-row items-center justify-center">
            <Ionicons name="add" size={18} color="#FFF" />
            <Text className="ml-1 text-[14px] font-bold text-white">{t('trips.newTrip')}</Text>
          </View>
        )}
        onDismiss={tripCoach.dismiss}
        onPressTarget={() => {
          tripCoach.dismiss();
          router.push('/trip/new');
        }}
      />
    </View>
  );
}
