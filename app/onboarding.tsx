import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Image, Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import MapView, { Marker, Polyline, PROVIDER_DEFAULT } from 'react-native-maps';
import Animated, {
  Easing,
  FadeIn,
  FadeInDown,
  FadeInUp,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { CtaButton } from '../src/components/CtaButton';
import { PlanningOverlay } from '../src/components/PlanningOverlay';
import { SpotThumb } from '../src/components/SpotThumb';
import { Wordmark } from '../src/components/Wordmark';
import { useAppActions } from '../src/store/AppStore';
import type { Category } from '../src/data/spots';
import type { LatLng } from '../src/lib/geo';
import { prepareFirstRunCoachMarks } from '../src/lib/firstRunCoachMarks';
import { pinFor } from '../src/data/pinStyle';
import { colors, fonts } from '../src/theme/colors';

// ── Supabase photo URL builder ──────────────────────────────────────────
const SB_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const photoUri = (path: string) => `${SB_URL}/storage/v1/object/public/spot-photos/${path}`;

// ── Demo data: 10 famous Tokyo spots from Supabase ──────────────────────

type DemoSpot = {
  id: string;
  name: string;
  emoji: string;
  category: Category;
  area: string;
  dwell: number;
  latitude: number;
  longitude: number;
  photoUrl: string;
};

const DEMO_SPOTS: DemoSpot[] = [
  { id: 'd1', name: '浅草寺', emoji: '⛩️', category: 'Temple', area: '浅草', dwell: 60, latitude: 35.7147651, longitude: 139.7966553, photoUrl: photoUri('ChIJ8T1GpMGOGGARDYGSgpooDWw.jpg') },
  { id: 'd2', name: '東京スカイツリー', emoji: '🗼', category: 'Sight', area: '押上', dwell: 90, latitude: 35.7100627, longitude: 139.8107004, photoUrl: photoUri('ChIJ35ov0dCOGGARKvdDH7NPHX0.jpg') },
  { id: 'd3', name: '渋谷スクランブル交差点', emoji: '📸', category: 'Sight', area: '渋谷', dwell: 30, latitude: 35.659482, longitude: 139.7005596, photoUrl: photoUri('ChIJK9EM68qLGGARacmu4KJj5SA.jpg') },
  { id: 'd4', name: '明治神宮', emoji: '⛩️', category: 'Temple', area: '原宿', dwell: 60, latitude: 35.6763976, longitude: 139.6993259, photoUrl: photoUri('ChIJ5SZMmreMGGARcz8QSTiJyo8.jpg') },
  { id: 'd5', name: '築地場外市場', emoji: '🍣', category: 'Food', area: '築地', dwell: 90, latitude: 35.6647703, longitude: 139.7702515, photoUrl: photoUri('ChIJW2cLzSGLGGARXAKXv6EkbqI.jpg') },
  { id: 'd6', name: '竹下通り', emoji: '🛍️', category: 'Shop', area: '原宿', dwell: 45, latitude: 35.6710335, longitude: 139.7051821, photoUrl: photoUri('ChIJlVne8bqMGGARtX5O6ojMvsI.jpg') },
  { id: 'd7', name: '新宿御苑', emoji: '🌳', category: 'Nature', area: '新宿', dwell: 60, latitude: 35.6851763, longitude: 139.7100517, photoUrl: photoUri('ChIJPyOTG8KMGGARh_IXobWxHmo.jpg') },
  { id: 'd8', name: '東京タワー', emoji: '🗼', category: 'Sight', area: '芝公園', dwell: 60, latitude: 35.6585805, longitude: 139.7454329, photoUrl: photoUri('ChIJCewJkL2LGGAR3Qmk0vCTGkg.jpg') },
  { id: 'd9', name: 'SHIBUYA SKY', emoji: '🌆', category: 'Sight', area: '渋谷', dwell: 60, latitude: 35.6586719, longitude: 139.7019848, photoUrl: photoUri('ChIJ4Rr2JWiLGGARcyRSHuZ-9G8.jpg') },
  { id: 'd10', name: 'teamLab Borderless', emoji: '🎨', category: 'Play', area: '虎ノ門', dwell: 120, latitude: 35.6620689, longitude: 139.7432671, photoUrl: photoUri('ChIJQ5Sa1PqJGGARUSaNKKOrMVg.jpg') },
];

const DEMO_PLAN: { day: number; spotIds: string[] }[] = [
  { day: 1, spotIds: ['d1', 'd2', 'd5', 'd8', 'd10'] },
  { day: 2, spotIds: ['d4', 'd6', 'd7', 'd3', 'd9'] },
];

// Pre-computed travel legs between consecutive spots
type Leg = { km: number; minutes: number; mode: 'walk' | 'transit' };
const DEMO_LEGS: Record<number, Leg[]> = {
  0: [
    { km: 1.9, minutes: 25, mode: 'walk' },
    { km: 8.4, minutes: 20, mode: 'transit' },
    { km: 3.2, minutes: 8, mode: 'transit' },
    { km: 0.6, minutes: 8, mode: 'walk' },
  ],
  1: [
    { km: 1.1, minutes: 14, mode: 'walk' },
    { km: 2.2, minutes: 5, mode: 'transit' },
    { km: 4.0, minutes: 10, mode: 'transit' },
    { km: 0.2, minutes: 3, mode: 'walk' },
  ],
};

const DEMO_DAY_STATS = [
  { totalKm: 14.0, totalMin: 61 },
  { totalKm: 7.5, totalMin: 32 },
];

// Hardcoded Mapbox walking routes (simplified)
const DEMO_ROUTES: Record<number, LatLng[]> = {
  0: [
    {latitude:35.714757,longitude:139.796481},{latitude:35.713721,longitude:139.80072},{latitude:35.714984,longitude:139.801873},
    {latitude:35.71146,longitude:139.808257},{latitude:35.70976,longitude:139.808662},{latitude:35.709907,longitude:139.810532},
    {latitude:35.709595,longitude:139.80866},{latitude:35.708977,longitude:139.808628},{latitude:35.708618,longitude:139.802357},
    {latitude:35.710688,longitude:139.798281},{latitude:35.711011,longitude:139.799195},{latitude:35.6996,longitude:139.792447},
    {latitude:35.695086,longitude:139.788885},{latitude:35.69167,longitude:139.788839},{latitude:35.68611,longitude:139.792773},
    {latitude:35.68399,longitude:139.792638},{latitude:35.677205,longitude:139.787785},{latitude:35.673103,longitude:139.786392},
    {latitude:35.670785,longitude:139.782125},{latitude:35.666228,longitude:139.779804},{latitude:35.658063,longitude:139.767823},
    {latitude:35.660286,longitude:139.767584},{latitude:35.660074,longitude:139.764948},{latitude:35.661511,longitude:139.761549},
    {latitude:35.663536,longitude:139.763391},{latitude:35.662943,longitude:139.76664},{latitude:35.665329,longitude:139.76932},
    {latitude:35.664784,longitude:139.770271},{latitude:35.66538,longitude:139.769632},{latitude:35.662943,longitude:139.76664},
    {latitude:35.663751,longitude:139.76286},{latitude:35.66181,longitude:139.761147},{latitude:35.662119,longitude:139.760534},
    {latitude:35.661512,longitude:139.760053},{latitude:35.662526,longitude:139.756774},{latitude:35.660355,longitude:139.754672},
    {latitude:35.660889,longitude:139.751236},{latitude:35.659512,longitude:139.750549},{latitude:35.659687,longitude:139.747708},
    {latitude:35.658316,longitude:139.747139},{latitude:35.659991,longitude:139.74317},{latitude:35.661661,longitude:139.743716},
    {latitude:35.661867,longitude:139.743166},
  ],
  1: [
    {latitude:35.675869,longitude:139.699426},{latitude:35.675603,longitude:139.699454},{latitude:35.675677,longitude:139.700772},
    {latitude:35.675258,longitude:139.701732},{latitude:35.669939,longitude:139.701918},{latitude:35.66971,longitude:139.702907},
    {latitude:35.669926,longitude:139.702935},{latitude:35.669952,longitude:139.704028},{latitude:35.671035,longitude:139.705179},
    {latitude:35.670898,longitude:139.704687},{latitude:35.671871,longitude:139.705014},{latitude:35.672011,longitude:139.705416},
    {latitude:35.672456,longitude:139.705477},{latitude:35.672461,longitude:139.705894},{latitude:35.673687,longitude:139.706683},
    {latitude:35.674385,longitude:139.706217},{latitude:35.674736,longitude:139.706878},{latitude:35.678243,longitude:139.705527},
    {latitude:35.678693,longitude:139.70614},{latitude:35.681269,longitude:139.707641},{latitude:35.682558,longitude:139.70894},
    {latitude:35.683377,longitude:139.708243},{latitude:35.684387,longitude:139.709456},{latitude:35.685191,longitude:139.709845},
    {latitude:35.684387,longitude:139.709456},{latitude:35.683377,longitude:139.708243},{latitude:35.682558,longitude:139.70894},
    {latitude:35.681269,longitude:139.707641},{latitude:35.678693,longitude:139.70614},{latitude:35.678259,longitude:139.705593},
    {latitude:35.678114,longitude:139.704698},{latitude:35.676758,longitude:139.705006},{latitude:35.676683,longitude:139.704549},
    {latitude:35.6753,longitude:139.704675},{latitude:35.674556,longitude:139.705031},{latitude:35.673637,longitude:139.703811},
    {latitude:35.67193,longitude:139.703029},{latitude:35.669366,longitude:139.702794},{latitude:35.669076,longitude:139.702155},
    {latitude:35.66353,longitude:139.701334},{latitude:35.66285,longitude:139.700712},{latitude:35.659618,longitude:139.700463},
    {latitude:35.659211,longitude:139.700976},{latitude:35.659265,longitude:139.70181},{latitude:35.65869,longitude:139.702044},
  ],
};

const CAT_TINT: Record<string, { bg: string; fg: string }> = {
  Food: { bg: '#FFE9D9', fg: '#C2410C' },
  Cafe: { bg: '#F0E7DA', fg: '#92400E' },
  Sight: { bg: '#DDEBFF', fg: '#2563EB' },
  Temple: { bg: '#E5E9F5', fg: '#475569' },
  Nature: { bg: '#DCF3E3', fg: '#15803D' },
  Shop: { bg: '#E7E0FB', fg: '#6D28D9' },
  Play: { bg: '#FCE3F0', fg: '#E11D6B' },
  Other: { bg: '#E3F1FF', fg: '#2563EB' },
};

const MODE_ICON = { walk: 'walk' as const, transit: 'subway' as const };

const demoSpotById = (id: string) => DEMO_SPOTS.find((s) => s.id === id)!;

function formatDist(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)}m`;
  return `${km.toFixed(1)}km`;
}

// ── Component ────────────────────────────────────────────────────────────

export default function Onboarding() {
  const router = useRouter();
  const { t } = useTranslation();
  const { setHasOnboarded } = useAppActions();
  const insets = useSafeAreaInsets();
  const { height: screenH } = useWindowDimensions();
  const [step, setStep] = useState(0);
  const [showTutorial, setShowTutorial] = useState(true);
  const [planning, setPlanning] = useState(false);
  const [planned, setPlanned] = useState(false);
  const [showSheet, setShowSheet] = useState(false);
  const [activeDay, setActiveDay] = useState(0);
  const mapRef = useRef<MapView>(null);

  // Animated sheet
  const sheetProgress = useSharedValue(0);
  const SHEET_MAX = Math.round(screenH * 0.50);

  const sheetAnimStyle = useAnimatedStyle(() => ({
    height: sheetProgress.value * SHEET_MAX,
    opacity: sheetProgress.value,
  }));

  // Fit map to active day's spots
  useEffect(() => {
    if (!planned || !mapRef.current) return;
    const daySpots = (DEMO_PLAN[activeDay]?.spotIds ?? []).map(demoSpotById);
    if (daySpots.length < 2) return;
    mapRef.current.fitToCoordinates(
      daySpots.map((s) => ({ latitude: s.latitude, longitude: s.longitude })),
      { edgePadding: { top: 80, right: 50, bottom: SHEET_MAX + 40, left: 50 }, animated: true },
    );
  }, [planned, activeDay, SHEET_MAX]);

  const generatePlan = useCallback(() => {
    setPlanning(true);
    setTimeout(() => {
      setPlanning(false);
      setPlanned(true);
      setActiveDay(0);
      // Phase 1: map reveal with route (no sheet)
      // Phase 2: sheet slides up after 2s
      setTimeout(() => {
        setShowSheet(true);
        sheetProgress.value = withTiming(1, {
          duration: 500,
          easing: Easing.out(Easing.cubic),
        });
      }, 2000);
    }, 6000);
  }, [sheetProgress]);

  const goToPaywall = async () => {
    // Onboarding is complete: mark it persisted so the launch router
    // (app/index.tsx) never sends the user back here on subsequent launches.
    await prepareFirstRunCoachMarks();
    setHasOnboarded(true);
    router.replace('/paywall?from=onboarding');
  };

  const mapSpots = useMemo(() => {
    if (!planned) return DEMO_SPOTS; // show all 10 before planning
    return (DEMO_PLAN[activeDay]?.spotIds ?? []).map(demoSpotById);
  }, [planned, activeDay]);

  // ── Step 0: Hook ─────────────────────────────────────────────────────

  if (step === 0) {
    return (
      <View className="flex-1">
        {/* Globe background image with blur via blurRadius */}
        <Image
          source={require('../assets/illustrations/onboarding-globe.png')}
          style={StyleSheet.absoluteFill}
          resizeMode="cover"
          blurRadius={3}
        />

        {/* Semi-transparent warm overlay for readability */}
        <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(244, 239, 231, 0.35)' }]} />

        <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
          <View className="flex-1 items-center justify-center px-8">
            <Animated.View entering={FadeIn.duration(600)}>
              <Wordmark size={40} color={colors.primary} />
            </Animated.View>

            <Animated.Text
              entering={FadeInUp.delay(300).duration(600)}
              style={{
                fontFamily: fonts.serif,
                fontSize: 32,
                fontWeight: '700',
                color: colors.ink,
                textAlign: 'center',
                marginTop: 40,
                lineHeight: 44,
              }}
            >
              {t('onboarding.hook')}
            </Animated.Text>
          </View>

          <View className="px-5 pb-4">
            <CtaButton label={t('onboarding.tryIt')} onPress={() => setStep(1)} />
          </View>
        </SafeAreaView>
      </View>
    );
  }

  // ── Step 1: Demo ─────────────────────────────────────────────────────

  const activeDaySpots = planned
    ? (DEMO_PLAN[activeDay]?.spotIds ?? []).map(demoSpotById)
    : [];

  const currentRoute = DEMO_ROUTES[activeDay] ?? [];
  const currentLegs = DEMO_LEGS[activeDay] ?? [];

  const renderSpotRow = (spot: DemoSpot, i: number) => {
    const cat = CAT_TINT[spot.category] ?? CAT_TINT.Other;
    const leg = currentLegs[i];
    return (
      <View key={spot.id}>
        <Animated.View entering={FadeInDown.delay(i * 80).duration(400)}>
          <View
            className="flex-row items-center rounded-xl2 p-2.5"
            style={{
              borderRadius: 18,
              borderWidth: 1,
              borderColor: colors.hairline,
              backgroundColor: colors.card,
            }}
          >
            <View className="mr-2 h-7 w-7 items-center justify-center rounded-full bg-base">
              <Text className="text-[13px] font-bold text-subtle">{i + 1}</Text>
            </View>
            <SpotThumb emoji={spot.emoji} category={spot.category} size={52} radius={12} photoUrl={spot.photoUrl} />
            <View className="ml-3 flex-1">
              <View className="flex-row items-center">
                <Ionicons name="sparkles" size={14} color={colors.primary} />
                <Text className="ml-1 text-[16px] font-bold text-ink" numberOfLines={1}>
                  {spot.name}
                </Text>
              </View>
              <View
                className="mt-1 flex-row items-center self-start rounded-full px-2 py-0.5"
                style={{ backgroundColor: cat.bg }}
              >
                <Ionicons name="location" size={11} color={cat.fg} />
                <Text className="ml-1 text-[12px] font-semibold" style={{ color: cat.fg }}>
                  {spot.category}
                </Text>
              </View>
            </View>
          </View>
        </Animated.View>

        {leg && (
          <Animated.View entering={FadeInDown.delay(i * 80 + 40).duration(300)}>
            <View className="flex-row items-center py-2 pl-9">
              <View
                className="flex-row items-center rounded-full bg-card px-3 py-1.5"
                style={{ borderWidth: 1, borderColor: colors.hairline }}
              >
                <Ionicons name={MODE_ICON[leg.mode]} size={15} color={colors.primary} />
                <Text className="ml-1.5 text-[13px] font-semibold text-ink">
                  {leg.minutes}{t('onboarding.min')} · {formatDist(leg.km)}
                </Text>
              </View>
            </View>
          </Animated.View>
        )}
      </View>
    );
  };

  const renderSpotListItem = (spot: DemoSpot, i: number) => (
    <Animated.View key={spot.id} entering={FadeInDown.delay(i * 60).duration(400)}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          padding: 12,
          borderRadius: 16,
          backgroundColor: colors.card,
          borderWidth: 1,
          borderColor: colors.hairline,
        }}
      >
        <SpotThumb emoji={spot.emoji} category={spot.category} size={40} radius={10} photoUrl={spot.photoUrl} />
        <View style={{ marginLeft: 12, flex: 1 }}>
          <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }} numberOfLines={1}>
            {spot.name}
          </Text>
          <Text style={{ fontSize: 13, color: colors.subtle, marginTop: 2 }}>
            {spot.area} · {spot.dwell}{t('onboarding.min')}
          </Text>
        </View>
      </View>
    </Animated.View>
  );

  const preplanSheetHeight = Math.round(screenH * 0.42);

  return (
    <View className="flex-1 bg-base">
      {/* Map */}
      <MapView
        ref={mapRef}
        provider={PROVIDER_DEFAULT}
        style={{ flex: 1 }}
        initialRegion={{
          latitude: 35.655,
          longitude: 139.755,
          latitudeDelta: 0.14,
          longitudeDelta: 0.18,
        }}
        scrollEnabled
        zoomEnabled
        rotateEnabled={false}
        pitchEnabled={false}
      >
        {mapSpots.map((s, idx) => {
          if (!planned) {
            const { color, icon } = pinFor(s.category);
            return (
              <Marker
                key={s.id}
                coordinate={{ latitude: s.latitude, longitude: s.longitude }}
                anchor={{ x: 0.5, y: 1 }}
                tracksViewChanges={false}
              >
                <View style={{ alignItems: 'center' }}>
                  <View style={{ height: 34, width: 34, borderRadius: 17, backgroundColor: color, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#FFF', shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3, shadowOffset: { width: 0, height: 2 } }}>
                    {icon ? (
                      <Image source={icon} style={{ width: 20, height: 20 }} resizeMode="contain" />
                    ) : (
                      <View style={{ width: 9, height: 9, borderRadius: 4.5, backgroundColor: '#FFF' }} />
                    )}
                  </View>
                  <View style={{ width: 0, height: 0, marginTop: -2, borderLeftWidth: 4, borderRightWidth: 4, borderTopWidth: 6, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: color }} />
                </View>
              </Marker>
            );
          }
          // After planning: numbered pins
          return (
            <Marker
              key={s.id}
              coordinate={{ latitude: s.latitude, longitude: s.longitude }}
              anchor={{ x: 0.5, y: 0.5 }}
              tracksViewChanges={false}
            >
              <View
                style={{
                  width: 28, height: 28, borderRadius: 14,
                  backgroundColor: colors.primary,
                  alignItems: 'center', justifyContent: 'center',
                  borderWidth: 2, borderColor: '#FFF',
                  shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3,
                  shadowOffset: { width: 0, height: 2 },
                }}
              >
                <Text style={{ color: '#FFF', fontSize: 13, fontWeight: '700' }}>{idx + 1}</Text>
              </View>
            </Marker>
          );
        })}

        {planned && currentRoute.length > 1 && (
          <Polyline coordinates={currentRoute} strokeColor={colors.primary} strokeWidth={3} />
        )}
      </MapView>

      {/* Summary overlay on map (during map reveal before sheet) */}
      {planned && !showSheet && (
        <Animated.View
          entering={FadeIn.delay(200).duration(500)}
          style={{
            position: 'absolute',
            top: insets.top + 50,
            left: 20,
            right: 20,
            backgroundColor: 'rgba(255,255,255,0.95)',
            borderRadius: 20,
            padding: 16,
            shadowColor: '#000',
            shadowOpacity: 0.15,
            shadowRadius: 10,
            shadowOffset: { width: 0, height: 4 },
            alignItems: 'center',
          }}
        >
          <Text style={{ fontFamily: fonts.serif, fontSize: 20, color: colors.ink, fontWeight: '700' }}>
            {t('onboarding.resultTitle')}
          </Text>
          <View style={{ flexDirection: 'row', gap: 16, marginTop: 8 }}>
            <View style={{ alignItems: 'center' }}>
              <Text style={{ fontSize: 22, fontWeight: '800', color: colors.primary }}>2</Text>
              <Text style={{ fontSize: 12, color: colors.subtle }}>{t('onboarding.statDays')}</Text>
            </View>
            <View style={{ alignItems: 'center' }}>
              <Text style={{ fontSize: 22, fontWeight: '800', color: colors.primary }}>10</Text>
              <Text style={{ fontSize: 12, color: colors.subtle }}>{t('onboarding.statSpots')}</Text>
            </View>
            <View style={{ alignItems: 'center' }}>
              <Text style={{ fontSize: 22, fontWeight: '800', color: colors.primary }}>22km</Text>
              <Text style={{ fontSize: 12, color: colors.subtle }}>{t('onboarding.statDistance')}</Text>
            </View>
          </View>
        </Animated.View>
      )}

      {/* Top nav */}
      <SafeAreaView edges={['top']} className="absolute left-0 right-0 top-0" pointerEvents="box-none">
        <View className="flex-row justify-between px-4 pt-1">
          <Pressable
            onPress={() => { setStep(0); setPlanned(false); setShowSheet(false); sheetProgress.value = 0; }}
            hitSlop={8}
            className="h-9 w-9 items-center justify-center rounded-full bg-white"
            style={{ shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 6 }}
          >
            <Ionicons name="chevron-back" size={22} color={colors.ink} />
          </Pressable>
        </View>
      </SafeAreaView>

      {/* Bottom sheet — pre-plan: static, post-plan: animated slide up */}
      {!planned ? (
        <View
          style={{
            position: 'absolute',
            bottom: 0, left: 0, right: 0,
            height: preplanSheetHeight,
            backgroundColor: '#FAF7F2',
            borderTopLeftRadius: 28, borderTopRightRadius: 28,
            shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 10,
            shadowOffset: { width: 0, height: -4 },
          }}
        >
          <View className="items-center pt-2">
            <View className="h-1 w-10 rounded-full bg-hairline" />
          </View>
          <View className="px-5 pt-3">
            <Text className="text-[22px] font-extrabold text-ink">{t('onboarding.demoTitle')}</Text>
            <Text className="mt-1 text-[14px] text-subtle">{t('onboarding.demoSub')}</Text>
          </View>
          <ScrollView
            className="flex-1 px-5"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 100, paddingTop: 12 }}
          >
            <View style={{ gap: 8 }}>
              {DEMO_SPOTS.map((spot, i) => renderSpotListItem(spot, i))}
            </View>
          </ScrollView>
          <View
            style={{
              position: 'absolute', bottom: 0, left: 0, right: 0,
              paddingHorizontal: 20, paddingBottom: insets.bottom + 16, paddingTop: 12,
              backgroundColor: '#FAF7F2',
            }}
          >
            {planning ? (
              <View style={{ height: 56, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                <ActivityIndicator size="small" color={colors.primary} />
                <Text style={{ fontSize: 14, color: colors.subtle }}>{t('onboarding.generating')}</Text>
              </View>
            ) : (
              <CtaButton label={t('onboarding.generateCta')} onPress={generatePlan} />
            )}
          </View>
        </View>
      ) : showSheet ? (
        <Animated.View
          style={[{
            position: 'absolute',
            bottom: 0, left: 0, right: 0,
            backgroundColor: '#FAF7F2',
            borderTopLeftRadius: 28, borderTopRightRadius: 28,
            shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 10,
            shadowOffset: { width: 0, height: -4 },
            overflow: 'hidden',
          }, sheetAnimStyle]}
        >
          <View className="items-center pt-2">
            <View className="h-1 w-10 rounded-full bg-hairline" />
          </View>

          <View className="px-5 pt-3">
            <Text className="text-[22px] font-extrabold text-ink">{t('onboarding.resultTitle')}</Text>
            <Text className="mt-1 text-[14px] text-subtle">
              {t('trip.days', { count: 2 })} · {t('trip.spotsCount', { count: 10 })} · {formatDist(21.5)}
            </Text>
          </View>

          {/* Day tabs */}
          <ScrollView
            horizontal showsHorizontalScrollIndicator={false}
            className="mt-3"
            style={{ flexGrow: 0, maxHeight: 48 }}
            contentContainerStyle={{ paddingHorizontal: 20, gap: 8, alignItems: 'center' }}
          >
            {DEMO_PLAN.map((_day, di) => {
              const active = activeDay === di;
              const stats = DEMO_DAY_STATS[di];
              return (
                <Pressable
                  key={di}
                  onPress={() => setActiveDay(di)}
                  className={`h-10 flex-row items-center rounded-full px-4 ${active ? 'bg-ink' : 'bg-card'}`}
                  style={{ borderWidth: active ? 0 : 1, borderColor: colors.hairline }}
                >
                  <Ionicons name="sunny-outline" size={15} color={active ? '#FFF' : colors.subtle} />
                  <Text className={`ml-1.5 text-[14px] font-semibold ${active ? 'text-white' : 'text-subtle'}`}>
                    {t('trip.day', { n: di + 1 })} · {formatDist(stats.totalKm)}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Timeline */}
          <ScrollView
            className="flex-1 px-5"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ paddingBottom: 100, paddingTop: 8 }}
          >
            <View>
              {activeDaySpots.map((spot, i) => renderSpotRow(spot, i))}
            </View>
          </ScrollView>

          {/* CTA */}
          <View
            style={{
              position: 'absolute', bottom: 0, left: 0, right: 0,
              paddingHorizontal: 20, paddingBottom: insets.bottom + 16, paddingTop: 12,
              backgroundColor: '#FAF7F2',
            }}
          >
            <CtaButton label={t('onboarding.startCta')} onPress={goToPaywall} />
          </View>
        </Animated.View>
      ) : null}

      {/* Planning overlay */}
      {planning && <PlanningOverlay />}

      {/* Tutorial overlay */}
      {step === 1 && showTutorial && (
        <View
          style={[StyleSheet.absoluteFill, {
            backgroundColor: 'rgba(0, 0, 0, 0.6)',
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 32,
          }]}
        >
          <Animated.View entering={FadeIn.duration(400)}>
            <Text style={{
              fontFamily: fonts.serif,
              fontSize: 24,
              fontWeight: '700',
              color: '#FFF',
              textAlign: 'center',
              lineHeight: 34,
            }}>
              {t('onboarding.tutorialTitle')}
            </Text>
            <Text style={{
              fontSize: 16,
              color: 'rgba(255,255,255,0.8)',
              textAlign: 'center',
              marginTop: 12,
              lineHeight: 24,
            }}>
              {t('onboarding.tutorialSub')}
            </Text>
            <Pressable
              onPress={() => setShowTutorial(false)}
              style={{
                marginTop: 28,
                height: 48,
                borderRadius: 24,
                backgroundColor: '#FFF',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{t('common.ok')}</Text>
            </Pressable>
          </Animated.View>
        </View>
      )}
    </View>
  );
}
