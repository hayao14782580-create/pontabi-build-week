import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, InteractionManager, Linking, Pressable, ScrollView, Share, Text, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import MapView, { Marker, Polyline, PROVIDER_DEFAULT } from 'react-native-maps';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { DraggableList } from '../../src/components/DraggableList';
import { ImportLimitSheet } from '../../src/components/ImportLimitSheet';
import { SpotThumb } from '../../src/components/SpotThumb';
import type { PlanId } from '../../src/config';
import { spotDisplayArea, spotDisplayName, type Category, type Spot } from '../../src/data/spots';
import { getGuide, type TripTransport } from '../../src/data/trips';
import { estimateLeg, fetchRoutePolyline, formatDistance, haversineKm, mapsDirectionsUrl, routeKm, dominantArea, type LatLng, type TravelMode } from '../../src/lib/geo';
import { DAY_BUDGET } from '../../src/lib/tripEngine';
import { showRewardedAd } from '../../src/lib/rewardedAds';
import { canCreateTrip, canWatchRewardedTrip, getActivePlan, grantRewardedTrips, recordTrip } from '../../src/lib/usage';
import { useApp } from '../../src/store/AppStore';
import { colors } from '../../src/theme/colors';

const MODE_ICON = { walk: 'walk', car: 'car', transit: 'subway' } as const;

function titleForActualDayCount(title: string, dayCount: number): string {
  if (/\s\d+日間$/.test(title)) return title.replace(/\s\d+日間$/, ` ${dayCount}日間`);
  if (/\s\d+\s+days?$/i.test(title)) return title.replace(/\s\d+\s+days?$/i, ` ${dayCount} days`);
  return title;
}
const CAT_TINT: Partial<Record<Category, { bg: string; fg: string }>> & { Other: { bg: string; fg: string } } = {
  Sight: { bg: '#FFE3EA', fg: '#E11D6B' },
  Food: { bg: '#FFE9D9', fg: '#C2410C' },
  Cafe: { bg: '#F0E7DA', fg: '#92400E' },
  Temple: { bg: '#ECE6FB', fg: '#6D28D9' },
  Shop: { bg: '#E2E8F0', fg: '#475569' },
  Wellness: { bg: '#FFE0DC', fg: '#DC2626' },
  Nature: { bg: '#DCF3E3', fg: '#15803D' },
  Other: { bg: '#E3F1FF', fg: '#2563EB' },
};

export default function TripDetail() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { trips, moveSpotToDay, swapTripSpot, reorderDay, setDayTransport, regenerateTrip, deleteTrip, createTrip, getSpot } = useApp();
  const [startTimePickerDay, setStartTimePickerDay] = useState<number | null>(null);
  const [pendingStartMinutes, setPendingStartMinutes] = useState(540);
  const [replanningStart, setReplanningStart] = useState(false);
  const [limitSheetVisible, setLimitSheetVisible] = useState(false);
  const [rewardBusy, setRewardBusy] = useState(false);
  const [rewardError, setRewardError] = useState<string | null>(null);
  const [limitPlan, setLimitPlan] = useState<PlanId>('free');
  const [rewardEnabled, setRewardEnabled] = useState(false);
  const [swapCandidateId, setSwapCandidateId] = useState<string | null>(null);
  const resolveSpots = (ids: string[]): Spot[] =>
    ids.map((sid) => getSpot(sid)).filter((s): s is Spot => !!s);
  const userTrip = trips.find((tr) => tr.id === id);
  const guide = userTrip ? undefined : getGuide(id);
  const isGuide = !!guide;
  const trip = userTrip ?? guide;
  const displayTripTitle = trip ? titleForActualDayCount(trip.title, trip.days.length) : '';
  const resolveDayTransport = (dayIndex: number): TripTransport => {
    const explicit = trip?.days[dayIndex]?.transport;
    if (explicit) return explicit;
    if (trip?.constraints?.forceTransport) return trip.constraints.forceTransport;
    let offset = 0;
    for (const region of trip?.assumptions?.regions ?? []) {
      if (dayIndex < offset + region.days) return region.transport;
      offset += region.days;
    }
    return 'walk+transit';
  };
  const travelModeForDay = (dayIndex: number): TravelMode =>
    resolveDayTransport(dayIndex) === 'car' ? 'car' : 'transit';
  const [tab, setTab] = useState<'overview' | 'unplanned' | number>(
    trip && trip.days.length > 0 ? 0 : 'overview',
  );
  const [routeCoords, setRouteCoords] = useState<LatLng[]>([]);
  const [mapReadyVersion, setMapReadyVersion] = useState(0);
  const routeCache = useRef(new Map<string, LatLng[]>());
  const mapRef = useRef<MapView>(null);

  // Draggable sheet (same pattern as home screen)
  const { height: screenH } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const SHEET_COLLAPSED = Math.round(screenH * 0.55);
  const SHEET_EXPANDED = Math.round(screenH * 0.85);
  const SHEET_PEEK = Math.round(screenH * 0.3);
  const sheetH = useSharedValue(SHEET_COLLAPSED);
  const sheetStart = useSharedValue(SHEET_COLLAPSED);

  const sheetPan = Gesture.Pan()
    .onStart(() => { sheetStart.value = sheetH.value; })
    .onUpdate((e) => {
      sheetH.value = Math.min(Math.max(sheetStart.value - e.translationY, SHEET_PEEK), SHEET_EXPANDED);
    })
    .onEnd((e) => {
      'worklet';
      const projected = sheetH.value - e.velocityY * 0.12;
      const points = [SHEET_PEEK, SHEET_COLLAPSED, SHEET_EXPANDED];
      let target = points[0];
      for (const p of points) {
        if (Math.abs(p - projected) < Math.abs(target - projected)) target = p;
      }
      sheetH.value = withTiming(target, { duration: 280, easing: Easing.out(Easing.cubic) });
    });
  const sheetAnim = useAnimatedStyle(() => ({ height: sheetH.value }));

  // Reset tab if it points beyond the current days array
  useEffect(() => {
    if (typeof tab === 'number' && trip && tab >= trip.days.length) {
      setTab(trip.days.length > 0 ? 0 : 'overview');
    }
    // Fix #10: When the last unplanned spot is moved to a day, reset tab.
    if (tab === 'unplanned' && trip && trip.unplanned.length === 0) {
      setTab(trip.days.length > 0 ? 0 : 'overview');
    }
  }, [tab, trip?.days.length, trip?.unplanned.length]);

  // Stable key for route re-fetch: only changes when the actual spot IDs change.
  const routeKey = typeof tab === 'number' && trip
    ? `${resolveDayTransport(tab)}:${(trip.days[tab]?.spotIds ?? []).join(',')}`
    : '';

  // Fetch real route polyline from OSRM when day tab changes (cached)
  useEffect(() => {
    if (typeof tab !== 'number' || !trip) { setRouteCoords([]); return; }
    const spots = resolveSpots(trip.days[tab]?.spotIds ?? []);
    if (spots.length < 2) { setRouteCoords([]); return; }
    const cached = routeCache.current.get(routeKey);
    if (cached) { setRouteCoords(cached); return; }
    let cancelled = false;
    fetchRoutePolyline(spots, travelModeForDay(tab)).then((coords) => {
      if (!cancelled) {
        routeCache.current.set(routeKey, coords);
        setRouteCoords(coords);
      }
    });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);

  // Fit map to the active day's spots when tab changes
  useEffect(() => {
    if (!mapRef.current || !trip) return;
    const spots = typeof tab === 'number'
      ? resolveSpots(trip.days[tab]?.spotIds ?? [])
      : allSpots;
    if (spots.length === 0) return;
    // fitToCoordinates with a single coordinate zooms to the max level
    // (blank beige tiles) — use a fixed comfortable delta instead. Same for
    // multiple spots at (nearly) identical coordinates.
    const lats = spots.map((s) => s.latitude);
    const lngs = spots.map((s) => s.longitude);
    const span = Math.max(Math.max(...lats) - Math.min(...lats), Math.max(...lngs) - Math.min(...lngs));
    if (spots.length === 1 || span < 0.002) {
      const latitudeDelta = 0.03;
      // MapView fills the screen, but the collapsed itinerary sheet covers
      // its lower 55%. Centering the coordinate in the full MapView therefore
      // hides the pin behind the sheet. Shift the camera south so the pin sits
      // at the center of the map area that is actually visible above it.
      const visibleMapHeight = Math.max(1, screenH - SHEET_COLLAPSED);
      const visibleCenterY = visibleMapHeight / 2;
      const pinOffsetFromFullCenter = 0.5 - visibleCenterY / screenH;
      const cameraCenterLatitude = lats[0] - latitudeDelta * pinOffsetFromFullCenter;
      mapRef.current.animateToRegion(
        {
          latitude: cameraCenterLatitude,
          longitude: lngs[0],
          latitudeDelta,
          longitudeDelta: 0.03,
        },
        350,
      );
      return;
    }
    mapRef.current.fitToCoordinates(
      spots.map((s) => ({ latitude: s.latitude, longitude: s.longitude })),
      { edgePadding: { top: 60, right: 40, bottom: SHEET_COLLAPSED + 20, left: 40 }, animated: true },
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, trip?.days, screenH, SHEET_COLLAPSED, mapReadyVersion]);

  const copyGuide = async (skipQuotaCheck = false) => {
    if (!trip) return;
    if (!skipQuotaCheck && !(await canCreateTrip())) {
      const [plan, canReward] = await Promise.all([getActivePlan(), canWatchRewardedTrip()]);
      setLimitPlan(plan);
      setRewardEnabled(canReward);
      setRewardError(null);
      setLimitSheetVisible(true);
      return;
    }
    const allIds = trip.days.flatMap((d) => d.spotIds);
    const validSpots = allIds.map((sid) => getSpot(sid)).filter((s): s is Spot => !!s);
    let ids = validSpots.map((s) => s.id);
    if (ids.length === 0) {
      Alert.alert(t('trip.copyNoSpots'));
      return;
    }

    // Fix #3: Guard against cross-country spread — cluster by proximity.
    if (validSpots.length >= 2) {
      let maxSpan = 0;
      for (let i = 0; i < validSpots.length; i++) {
        for (let j = i + 1; j < validSpots.length; j++) {
          maxSpan = Math.max(maxSpan, haversineKm(validSpots[i], validSpots[j]));
        }
      }
      if (maxSpan > 500) {
        // Group by proximity: simple single-linkage clustering with 100km threshold
        const clusters: Spot[][] = [];
        for (const sp of validSpots) {
          let placed = false;
          for (const cl of clusters) {
            if (cl.some((c) => haversineKm(c, sp) < 100)) {
              cl.push(sp);
              placed = true;
              break;
            }
          }
          if (!placed) clusters.push([sp]);
        }
        const largest = clusters.reduce((a, b) => (a.length >= b.length ? a : b));
        if (largest.length < validSpots.length) {
          ids = largest.map((s) => s.id);
          Alert.alert(t('trip.copySplit', { count: ids.length }));
        }
      }
    }

    // Fix #3: Show missing-spots alert AFTER navigation so it doesn't race.
    const missingCount = allIds.length - validSpots.length;
    const newId = await createTrip(trip.title, ids, trip.days.length);
    const recorded = await recordTrip();
    if (!recorded) {
      deleteTrip(newId);
      const [plan, canReward] = await Promise.all([getActivePlan(), canWatchRewardedTrip()]);
      setLimitPlan(plan);
      setRewardEnabled(canReward);
      setLimitSheetVisible(true);
      return;
    }
    router.replace(`/trip/${newId}`);
    if (missingCount > 0) {
      InteractionManager.runAfterInteractions(() => {
        Alert.alert(t('trip.copySomeMissing', { found: validSpots.length, total: allIds.length }));
      });
    }
  };

  const watchAdForGuideCopy = async () => {
    if (rewardBusy) return;
    setRewardBusy(true);
    setRewardError(null);
    const result = await showRewardedAd('trip');
    if (result === 'earned') {
      try {
        const remaining = await grantRewardedTrips(1);
        if (remaining <= 0) {
          const plan = await getActivePlan();
          setLimitPlan(plan);
          setRewardEnabled(false);
          setRewardError(t('trip.rewardLimitReached'));
          setRewardBusy(false);
          return;
        }
        setLimitSheetVisible(false);
        await copyGuide(true);
      } catch (error) {
        console.warn('[trip guide] failed to grant rewarded trip', error);
        setRewardError(t('import.rewardAdError'));
      }
    } else if (result === 'unavailable') {
      setRewardError(t('import.rewardAdError'));
    }
    setRewardBusy(false);
  };

  const shareTrip = async () => {
    if (!trip) return;
    const lines: string[] = [`📍 ${displayTripTitle}`, ''];
    for (let di = 0; di < trip.days.length; di++) {
      const daySpots = resolveSpots(trip.days[di].spotIds);
      const area = daySpots.length > 0 ? dominantArea(daySpots) : '';
      lines.push(`── Day ${di + 1}${area ? ` · ${area}` : ''} ──`);
      lines.push(`  ${resolveDayTransport(di) === 'car' ? `🚗 ${t('trip.transportCar')}` : `🚆 ${t('trip.transportTransit')}`}`);
      if (daySpots.length === 0) {
        lines.push(`  ${t('trip.emptyDay')}`);
      } else {
        for (const s of daySpots) {
          lines.push(`  ${s.emoji} ${spotDisplayName(s, i18n.language)}`);
        }
      }
      lines.push('');
    }
    lines.push(t('trip.sharedFooter'));
    await Share.share({ message: lines.join('\n') });
  };

  const allSpots = useMemo(() => {
    if (!trip) return [];
    const ids = [...trip.days.flatMap((d) => d.spotIds), ...trip.unplanned];
    return resolveSpots(ids);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [trip, getSpot]);

  if (!trip) {
    return (
      <View className="flex-1 items-center justify-center bg-base">
        <Text className="text-[16px] text-subtle">{t('trip.notFound')}</Text>
        <Pressable onPress={() => router.back()} className="mt-4 h-10 flex-row items-center rounded-full bg-card px-4" style={{ borderWidth: 1, borderColor: colors.hairline }}>
          <Ionicons name="chevron-back" size={18} color={colors.ink} />
          <Text className="ml-1 text-[14px] text-ink">{t('common.back')}</Text>
        </Pressable>
      </View>
    );
  }

  const totalSpots = trip.days.reduce((n, d) => n + d.spotIds.length, 0) + trip.unplanned.length;
  const swapCandidate = swapCandidateId ? getSpot(swapCandidateId) : undefined;

  const showDayTransportPicker = (dayIndex: number) => {
    if (isGuide) return;
    Alert.alert(
      `${t('trip.day', { n: dayIndex + 1 })} · ${t('trip.changeTransport')}`,
      undefined,
      [
        { text: t('trip.transportCar'), onPress: () => setDayTransport(trip.id, dayIndex, 'car') },
        { text: t('trip.transportTransit'), onPress: () => setDayTransport(trip.id, dayIndex, 'walk+transit') },
        { text: t('common.cancel'), style: 'cancel' },
      ],
    );
  };

  const dayStartForIndex = (dayIndex: number): number =>
    trip?.constraints?.dayStartMinutesByDay?.[dayIndex]
      ?? trip?.constraints?.dayStartMinutes
      ?? 540;

  const formatStartTime = (minutes: number): string => {
    const hours = String(Math.floor(minutes / 60)).padStart(2, '0');
    const mins = String(minutes % 60).padStart(2, '0');
    return `${hours}:${mins}`;
  };

  const showDayStartPicker = (dayIndex: number) => {
    if (isGuide) return;
    setPendingStartMinutes(dayStartForIndex(dayIndex));
    setStartTimePickerDay(dayIndex);
  };

  const showSpotActions = (spot: Spot, dayIndex: number) => {
    const buttons: { text: string; onPress?: () => void; style?: 'cancel' | 'destructive' }[] = [];
    // Move to other days
    trip.days.forEach((_, di) => {
      if (di === dayIndex) return;
      buttons.push({
        text: t('trip.moveToDay', { n: di + 1 }),
        onPress: () => moveSpotToDay(trip.id, spot.id, di),
      });
    });
    // Move to unplanned
    buttons.push({
      text: t('trip.moveToUnplanned'),
      onPress: () => moveSpotToDay(trip.id, spot.id, 'unplanned'),
    });
    // View spot detail
    buttons.push({
      text: t('spot.about'),
      onPress: () => router.push(`/spot/${spot.id}`),
    });
    // Open in Maps
    buttons.push({
      text: t('trip.openInMaps'),
      onPress: () => Linking.openURL(mapsDirectionsUrl(spot, travelModeForDay(dayIndex))),
    });
    // Cancel
    buttons.push({ text: t('common.cancel'), style: 'cancel' });
    Alert.alert(spotDisplayName(spot, i18n.language), undefined, buttons);
  };

  const renderRow = (spot: Spot, i: number, spots: Spot[], dayIndex: number, dragging: boolean) => {
    const next = spots[i + 1];
    const leg = next ? estimateLeg(spot, next, travelModeForDay(dayIndex)) : null;
    const cat = CAT_TINT[spot.category] ?? CAT_TINT.Other;
    return (
      <View>
        <Pressable
          onPress={() => isGuide ? router.push(`/spot/${spot.id}`) : showSpotActions(spot, dayIndex)}
          className="flex-row items-center rounded-xl2 p-2.5"
          style={{ borderRadius: 18, borderWidth: 1, borderColor: dragging ? colors.primary : colors.hairline, backgroundColor: colors.card }}
        >
          <View className="mr-2 h-7 w-7 items-center justify-center rounded-full bg-base">
            <Text className="text-[13px] font-bold text-subtle">{i + 1}</Text>
          </View>
          <SpotThumb emoji={spot.emoji} category={spot.category} size={52} radius={12} photoUrl={spot.photoUrl} />
          <View className="ml-3 flex-1">
            <View className="flex-row items-center">
              <Ionicons name="sparkles" size={14} color={colors.primary} />
              <Text className="ml-1 text-[16px] font-bold text-ink" numberOfLines={1}>
                {spotDisplayName(spot, i18n.language)}
              </Text>
            </View>
            <View className="mt-1 flex-row items-center self-start rounded-full px-2 py-0.5" style={{ backgroundColor: cat.bg }}>
              <Ionicons name="location" size={11} color={cat.fg} />
              <Text className="ml-1 text-[12px] font-semibold" style={{ color: cat.fg }}>
                {spot.category}
              </Text>
            </View>
          </View>
          {isGuide ? null : (
            <View className="ml-1 h-10 w-10 items-center justify-center rounded-xl" style={{ backgroundColor: colors.base }}>
              <Ionicons name="reorder-three" size={24} color={colors.ink} />
            </View>
          )}
        </Pressable>

        {leg ? (
          <View className="flex-row items-center justify-between py-2 pl-9 pr-1">
            <View className="flex-row items-center rounded-full bg-card px-3 py-1.5" style={{ borderWidth: 1, borderColor: colors.hairline }}>
              <Ionicons name={MODE_ICON[leg.mode]} size={15} color={colors.primary} />
              <Text className="ml-1.5 text-[13px] font-semibold text-ink">
                {leg.minutes}m · {formatDistance(leg.km)}
              </Text>
            </View>
            <Pressable
              onPress={() => Linking.openURL(mapsDirectionsUrl(next, travelModeForDay(dayIndex)))}
              className="h-9 w-9 items-center justify-center rounded-full bg-primary"
            >
              <Ionicons name="navigate" size={17} color="#FFF" />
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  };

  const renderTimeline = (dayIndex: number) => {
    if (dayIndex < 0 || dayIndex >= trip.days.length) return null;
    const spots = resolveSpots(trip.days[dayIndex].spotIds);
    if (spots.length === 0) {
      return <Text className="mt-8 text-center text-[15px] text-subtle">{t('trip.emptyDay')}</Text>;
    }
    const area = dominantArea(spots);
    const km = routeKm(spots);
    const dayLodgingId = trip.dayLodging?.[dayIndex] ?? null;
    const dayLodgingSpot = dayLodgingId ? getSpot(dayLodgingId) : undefined;
    return (
      <View>
        <View className="mb-2 mt-3 flex-row items-center justify-between">
          <Text className="text-[20px] font-extrabold text-ink">{area}</Text>
          <Text className="text-[14px] text-subtle">
            {formatDistance(km)} · {t('trip.spotsCount', { count: spots.length })}
          </Text>
        </View>

        {/* Day lodging header */}
        {dayLodgingSpot && (
          <Pressable
            onPress={() => router.push(`/spot/${dayLodgingSpot.id}`)}
            className="mb-2 flex-row items-center rounded-xl px-3 py-2"
            style={{ backgroundColor: colors.primarySoft, borderRadius: 12 }}
          >
            <Ionicons name="bed-outline" size={15} color={colors.primary} />
            <Text className="ml-1.5 text-[13px] font-semibold" style={{ color: colors.primary }} numberOfLines={1}>
              {t('trip.stayingAt', { name: spotDisplayName(dayLodgingSpot, i18n.language) })}
            </Text>
          </Pressable>
        )}

        {/* Fix #6: Day overloaded warning */}
        {(() => {
          let roughTotal = 0;
          for (let i = 0; i < spots.length; i++) {
            roughTotal += spots[i].dwell ?? 30;
            if (i > 0) roughTotal += estimateLeg(spots[i - 1], spots[i], travelModeForDay(dayIndex)).minutes;
          }
          if (roughTotal > DAY_BUDGET) {
            return (
              <View className="mt-1 mb-2 flex-row items-center rounded-lg px-3 py-2" style={{ backgroundColor: '#FFF7ED' }}>
                <Ionicons name="warning-outline" size={14} color="#92400E" />
                <Text className="ml-1.5 text-[13px] font-medium" style={{ color: '#92400E' }}>
                  {t('trip.dayOverloaded')}
                </Text>
              </View>
            );
          }
          return null;
        })()}

        {isGuide ? (
          spots.map((spot, i) => <View key={spot.id}>{renderRow(spot, i, spots, dayIndex, false)}</View>)
        ) : (
          <DraggableList
            data={spots}
            keyOf={(s) => s.id}
            onReorder={(ids) => reorderDay(trip.id, dayIndex, ids)}
            renderItem={(spot, i, dragging) => renderRow(spot, i, spots, dayIndex, dragging)}
          />
        )}
      </View>
    );
  };

  const renderUnplanned = () => {
    const spots = resolveSpots(trip.unplanned);
    if (spots.length === 0) {
      return <Text className="mt-8 text-center text-[15px] text-subtle">{t('trip.emptyUnplanned')}</Text>;
    }
    const reasons = trip.unplannedReasons ?? {};
    const hasSwapTargets = trip.days.some((day) => day.spotIds.length > 0);
    return (
      <View className="mt-3">
        <Text className="mb-2 text-[15px] font-bold text-ink">{t('result.candidates')}</Text>
        {spots.map((spot) => {
          const reason = reasons[spot.id];
          const reasonLabel = reason ? t(`trip.dropReason.${reason}`) : undefined;
          return (
            <View
              key={spot.id}
              className="mb-2 rounded-xl2 bg-card p-2.5"
              style={{ borderRadius: 18, borderWidth: 1, borderColor: colors.hairline }}
            >
              <View className="flex-row items-center">
                <SpotThumb emoji={spot.emoji} category={spot.category} size={48} radius={12} photoUrl={spot.photoUrl} />
                <View className="ml-3 flex-1">
                  <Text className="text-[16px] font-bold text-ink" numberOfLines={1}>{spotDisplayName(spot, i18n.language)}</Text>
                  <Text className="mt-0.5 text-[13px] text-subtle">{spot.category} · {spotDisplayArea(spot, i18n.language)}</Text>
                </View>
                <Pressable
                  onPress={() => setSwapCandidateId(spot.id)}
                  disabled={isGuide || !hasSwapTargets}
                  className="rounded-full px-3 py-1.5"
                  style={{ backgroundColor: colors.primarySoft, opacity: isGuide || !hasSwapTargets ? 0.45 : 1 }}
                >
                  <Text className="text-[13px] font-bold text-primary">{t('trip.swapCandidate')}</Text>
                </Pressable>
              </View>
              {reasonLabel ? (
                <View className="mt-1.5 flex-row items-center rounded-lg px-2 py-1" style={{ backgroundColor: '#FFF7ED' }}>
                  <View className="flex-1 flex-row items-center">
                    <Ionicons name="information-circle-outline" size={13} color="#92400E" />
                    <Text className="ml-1 text-[12px]" style={{ color: '#92400E' }}>{reasonLabel}</Text>
                  </View>
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    );
  };

  const renderOverview = () => (
    <View className="mt-3">
      {trip.days.map((d, di) => {
        const spots = resolveSpots(d.spotIds);
        return (
          <Pressable
            key={di}
            onPress={() => setTab(di)}
            className="mb-3 rounded-xl2 bg-card p-4"
            style={{ borderRadius: 18, borderWidth: 1, borderColor: colors.hairline }}
          >
            <View className="flex-row items-center justify-between">
              <Text className="text-[17px] font-bold text-ink">
                {t('trip.day', { n: di + 1 })}{spots.length > 0 ? ` · ${dominantArea(spots)}` : ''}
              </Text>
              {spots.length > 0 ? (
                <Text className="text-[13px] text-subtle">{formatDistance(routeKm(spots))} · {spots.length}</Text>
              ) : (
                <Text className="text-[13px] text-subtle">{t('trip.emptyDay')}</Text>
              )}
            </View>
            {!isGuide && (
              <View className="mt-3 flex-row" style={{ gap: 8 }}>
                <Pressable
                  onPress={(event) => {
                    event.stopPropagation();
                    showDayStartPicker(di);
                  }}
                  className="h-9 flex-row items-center rounded-full bg-base px-3"
                  style={{ borderWidth: 1, borderColor: colors.hairline }}
                >
                  <Ionicons name="time-outline" size={15} color={colors.primary} />
                  <Text className="ml-1.5 text-[13px] font-semibold text-ink">
                    {formatStartTime(dayStartForIndex(di))}〜
                  </Text>
                </Pressable>
                <Pressable
                  onPress={(event) => {
                    event.stopPropagation();
                    showDayTransportPicker(di);
                  }}
                  className="h-9 flex-row items-center rounded-full bg-base px-3"
                  style={{ borderWidth: 1, borderColor: colors.hairline }}
                >
                  <Ionicons
                    name={resolveDayTransport(di) === 'car' ? 'car-outline' : 'train-outline'}
                    size={15}
                    color={colors.primary}
                  />
                  <Text className="ml-1.5 text-[13px] font-semibold text-ink">
                    {resolveDayTransport(di) === 'car' ? t('trip.transportCar') : t('trip.transportTransit')}
                  </Text>
                </Pressable>
              </View>
            )}
            {spots.length > 0 && (
              <View className="mt-2 flex-row" style={{ gap: 6 }}>
                {spots.map((s) => (
                  <SpotThumb key={s.id} emoji={s.emoji} category={s.category} size={40} radius={10} photoUrl={s.photoUrl} />
                ))}
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );

  const applyDayStart = async () => {
    if (!userTrip || startTimePickerDay == null || replanningStart) return;
    const fallback = userTrip.constraints?.dayStartMinutes ?? 540;
    const dayStartMinutesByDay = Array.from(
      { length: userTrip.days.length },
      (_, index) => userTrip.constraints?.dayStartMinutesByDay?.[index] ?? fallback,
    );
    dayStartMinutesByDay[startTimePickerDay] = pendingStartMinutes;

    setReplanningStart(true);
    const ok = await regenerateTrip(userTrip.id, { dayStartMinutesByDay });
    setReplanningStart(false);
    if (ok) {
      setStartTimePickerDay(null);
    } else {
      Alert.alert(t('wizard.generateError'));
    }
  };

  // ── Assumption chips data ─────────────────────────────────────────────
  const assumptionChips = (() => {
    if (!trip) return [];
    const chips: { key: string; icon: keyof typeof Ionicons.glyphMap; label: string; onPress?: () => void }[] = [];

    // The selected day owns its transport setting. Overview cards expose the
    // same picker for every day, so mixed car/transit trips are explicit.
    if (typeof tab === 'number' && tab < trip.days.length) {
      const isCar = resolveDayTransport(tab) === 'car';
      const icon: keyof typeof Ionicons.glyphMap = isCar ? 'car-outline' : 'train-outline';
      const transportLabel = isCar ? t('trip.transportCar') : t('trip.transportTransit');
      chips.push({
        key: `transport-day-${tab}`,
        icon,
        label: `${t('trip.day', { n: tab + 1 })} · ${transportLabel}`,
        onPress: () => showDayTransportPicker(tab),
      });
      chips.push({
        key: `start-day-${tab}`,
        icon: 'time-outline',
        label: `${formatStartTime(dayStartForIndex(tab))}〜`,
        onPress: () => showDayStartPicker(tab),
      });
    }

    // Flight chip
    if (trip.assumptions?.interRegionFlight) {
      chips.push({
        key: 'flight',
        icon: 'airplane-outline',
        label: t('trip.flightBetween'),
      });
    }

    return chips;
  })();

  const candidateCount = trip.unplanned.length;
  const TABS: { key: 'overview' | 'unplanned' | number; label: string; icon: keyof typeof Ionicons.glyphMap }[] = [
    { key: 'overview' as const, label: t('trip.overview'), icon: 'grid-outline' as const },
    ...trip.days.map((_, i) => ({ key: i, label: t('trip.day', { n: i + 1 }), icon: 'sunny-outline' as const })),
    ...(candidateCount > 0
      ? [{ key: 'unplanned' as const, label: `${t('result.candidates')}(${candidateCount})`, icon: 'file-tray-outline' as const }]
      : []),
  ];

  return (
    <View className="flex-1 bg-base">
      {/* mini map header */}
      {allSpots.length > 0 && startTimePickerDay == null ? (
        <MapView
          ref={mapRef}
          provider={PROVIDER_DEFAULT}
          style={{ flex: 1 }}
          showsPointsOfInterests={false}
          onMapReady={() => setMapReadyVersion((version) => version + 1)}
          initialRegion={{
          latitude: allSpots[0].latitude,
          longitude: allSpots[0].longitude,
          latitudeDelta: 0.12,
          longitudeDelta: 0.12,
        }}>
          {allSpots.map((s) => {
            const daySpotIds = typeof tab === 'number' && trip ? (trip.days[tab]?.spotIds ?? []) : [];
            const orderIdx = daySpotIds.indexOf(s.id);
            const orderNum = orderIdx >= 0 ? orderIdx + 1 : undefined;
            return (
              <Marker key={s.id} coordinate={{ latitude: s.latitude, longitude: s.longitude }} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
                <View style={{
                  width: 28, height: 28, borderRadius: 14,
                  backgroundColor: orderNum != null ? colors.primary : colors.subtle,
                  alignItems: 'center', justifyContent: 'center',
                  borderWidth: 2, borderColor: '#FFF',
                  shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3,
                  shadowOffset: { width: 0, height: 2 },
                }}>
                  {orderNum != null ? (
                    <Text style={{ color: '#FFF', fontSize: 13, fontWeight: '700' }}>{orderNum}</Text>
                  ) : (
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: '#FFF' }} />
                  )}
                </View>
              </Marker>
            );
          })}
          {routeCoords.length > 1 ? (
            <Polyline
              coordinates={routeCoords}
              strokeColor={colors.primary}
              strokeWidth={3}
            />
          ) : null}
        </MapView>
      ) : startTimePickerDay != null ? (
        // Native MapKit can flash black when another interactive layer is
        // composited above it. Pause the map while the time editor is open;
        // the dimmed neutral surface reads as part of the sheet transition.
        <View style={{ flex: 1, backgroundColor: colors.card }} />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.base }}>
          <Ionicons name="map-outline" size={48} color={colors.hairline} />
          <Text style={{ fontSize: 15, color: colors.subtle, marginTop: 12 }}>{t('trip.emptyMap')}</Text>
        </View>
      )}

      <SafeAreaView edges={['top']} className="absolute left-0 right-0 top-0" pointerEvents="box-none">
        <View className="flex-row justify-between px-4 pt-1">
          <Pressable onPress={() => router.back()} hitSlop={8} accessibilityLabel={t('common.back')} accessibilityRole="button" className="h-9 w-9 items-center justify-center rounded-full bg-white" style={{ shadowColor: '#000', shadowOpacity: 0.15, shadowRadius: 6 }}>
            <Ionicons name="chevron-back" size={22} color={colors.ink} />
          </Pressable>
        </View>
      </SafeAreaView>

      {/* sheet */}
      <GestureDetector gesture={sheetPan}>
      <Animated.View style={[{ position: 'absolute', bottom: 0, left: 0, right: 0, backgroundColor: '#FAF7F2', borderTopLeftRadius: 28, borderTopRightRadius: 28, shadowColor: '#000', shadowOpacity: 0.1, shadowRadius: 10, shadowOffset: { width: 0, height: -4 } }, sheetAnim]}>
        <View className="items-center pt-2"><View className="h-1 w-10 rounded-full bg-hairline" /></View>

        <View className="px-5 pt-3">
          <View className="flex-row items-center">
            <Text className="text-[22px] font-extrabold text-ink" numberOfLines={1} style={{ flex: 1 }}>{displayTripTitle}</Text>
            {isGuide ? (
              <Pressable onPress={() => void copyGuide()} hitSlop={8} className="ml-2 h-9 flex-row items-center rounded-full bg-primary px-3">
                <Ionicons name="copy-outline" size={16} color="#FFF" />
                <Text className="ml-1 text-[13px] font-bold text-white">{t('trip.copyGuide')}</Text>
              </Pressable>
            ) : (<>
              <Pressable onPress={shareTrip} hitSlop={8} className="ml-2 h-9 w-9 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
                <Ionicons name="share-outline" size={18} color={colors.subtle} />
              </Pressable>
              <Pressable onPress={() => {
                Alert.alert(
                  t('trip.deleteTitle'),
                  t('trip.deleteConfirm', { title: displayTripTitle }),
                  [
                    { text: t('common.cancel'), style: 'cancel' },
                    { text: t('common.delete'), style: 'destructive', onPress: () => {
                      // Fix #12: Navigate back first to avoid "not found" flash.
                      router.back();
                      InteractionManager.runAfterInteractions(() => deleteTrip(trip.id));
                    } },
                  ],
                );
              }} hitSlop={8} className="ml-2 h-9 w-9 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
                <Ionicons name="trash-outline" size={18} color={colors.subtle} />
              </Pressable>
            </>)}
          </View>
          <Text className="mt-1 text-[14px] text-subtle">
            {t('trip.days', { count: trip.days.length })} · {t('trip.spotsCount', { count: totalSpots })}
          </Text>
        </View>

        {/* Assumption chips */}
        {assumptionChips.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2" style={{ flexGrow: 0, maxHeight: 40 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 6, alignItems: 'center' }}>
            {assumptionChips.map((chip) => (
              <Pressable
                key={chip.key}
                onPress={chip.onPress}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingHorizontal: 10,
                  height: 30,
                  borderRadius: 999,
                  backgroundColor: colors.card,
                  borderWidth: 1,
                  borderColor: colors.hairline,
                }}
              >
                <Ionicons name={chip.icon} size={14} color={colors.subtle} />
                <Text style={{ marginLeft: 4, fontSize: 12, fontWeight: '600', color: colors.subtle }}>{chip.label}</Text>
              </Pressable>
            ))}
          </ScrollView>
        )}

        {/* tabs */}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-3" style={{ flexGrow: 0, maxHeight: 48 }} contentContainerStyle={{ paddingHorizontal: 20, gap: 8, alignItems: 'center' }}>
          {TABS.map((tb) => {
            const active = tb.key === tab;
            return (
              <Pressable
                key={String(tb.key)}
                onPress={() => setTab(tb.key)}
                className={`h-10 flex-row items-center rounded-full px-4 ${active ? 'bg-ink' : 'bg-card'}`}
                style={{ borderWidth: active ? 0 : 1, borderColor: colors.hairline }}
              >
                <Ionicons name={tb.icon} size={15} color={active ? '#FFF' : colors.subtle} />
                <Text className={`ml-1.5 text-[14px] font-semibold ${active ? 'text-white' : 'text-subtle'}`}>{tb.label}</Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <ScrollView className="flex-1 px-5" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 80 }}>
          {tab === 'overview' ? renderOverview() : tab === 'unplanned' ? renderUnplanned() : renderTimeline(tab)}

          {/* Lodging recommendation (show when no lodging is set) */}
          {!isGuide && !trip.constraints?.lodgingSpotId && typeof tab === 'number' && tab < trip.days.length && (
            <View className="mt-6 rounded-xl2 bg-card p-4" style={{ borderRadius: 18, borderWidth: 1, borderColor: colors.hairline }}>
              <View className="flex-row items-center">
                <Text className="text-[16px]">💡</Text>
                <Text className="ml-2 text-[16px] font-bold text-ink">{t('result.lodgingRec')}</Text>
              </View>
              <Text className="mt-2 text-[14px] text-subtle">
                {t('result.searchHotel', { area: dominantArea(resolveSpots(trip.days[tab].spotIds)) })}
              </Text>
              <View className="mt-3 flex-row" style={{ gap: 8 }}>
                {(() => {
                  const area = dominantArea(resolveSpots(trip.days[tab as number].spotIds));
                  const q = encodeURIComponent(area);
                  const bookingLinks: { key: string; url: string }[] = [
                    { key: 'trip.bookRakuten', url: 'https://travel.rakuten.co.jp/' },
                    { key: 'trip.bookBooking', url: `https://www.booking.com/searchresults.html?ss=${q}` },
                    { key: 'trip.bookAgoda', url: `https://www.agoda.com/search?q=${q}` },
                  ];
                  return bookingLinks.map((link) => (
                    <Pressable
                      key={link.key}
                      onPress={() => Linking.openURL(link.url)}
                      className="flex-1 items-center rounded-xl bg-base py-2.5"
                      style={{ borderWidth: 1, borderColor: colors.hairline }}
                    >
                      <Text className="text-[12px] font-semibold text-subtle">{t(link.key)}</Text>
                    </Pressable>
                  ));
                })()}
              </View>
            </View>
          )}
        </ScrollView>

        {/* View on map button */}
        {!isGuide && (
          <View style={{ position: 'absolute', bottom: 30, left: 20, right: 20 }}>
            <Pressable
              onPress={() => {
                sheetH.value = withTiming(SHEET_PEEK, { duration: 280, easing: Easing.out(Easing.cubic) });
              }}
              className="h-[48px] flex-row items-center justify-center rounded-full bg-ink"
              style={{ shadowColor: '#000', shadowOpacity: 0.2, shadowRadius: 8, shadowOffset: { width: 0, height: 4 } }}
            >
              <Ionicons name="map-outline" size={18} color="#FFF" />
              <Text className="ml-2 text-[15px] font-bold text-white">{t('result.viewOnMap')}</Text>
            </Pressable>
          </View>
        )}
      </Animated.View>
      </GestureDetector>
      <ImportLimitSheet
        visible={limitSheetVisible}
        title={t('trip.limitTitle')}
        body={t(limitPlan === 'free'
          ? (rewardEnabled ? 'trip.limitBody' : 'trip.freeMaxLimitBody')
          : 'trip.premiumLimitBody')}
        dismissLabel={t('share.later')}
        upgradeLabel={t(limitPlan === 'free' ? 'trip.rewardUpgradeCta' : 'trip.upgradePlusCta')}
        rewardLabel={t('trip.rewardAd')}
        rewardLoadingLabel={t('import.rewardAdLoading')}
        rewardBusy={rewardBusy}
        rewardError={rewardError}
        rewardEnabled={rewardEnabled}
        benefit1={t(limitPlan === 'free' ? 'trip.rewardBenefit1' : 'trip.plusBenefit1')}
        benefit2={t(limitPlan === 'free' ? 'trip.rewardBenefit2' : 'trip.plusBenefit2')}
        onDismiss={() => setLimitSheetVisible(false)}
        onReward={() => void watchAdForGuideCopy()}
        onUpgrade={() => {
          setLimitSheetVisible(false);
          router.push(limitPlan === 'free' ? '/paywall' : '/paywall?tier=premium_plus');
        }}
      />
      {swapCandidate && (
        <View className="absolute inset-0 justify-end" style={{ zIndex: 110 }}>
          <Pressable
            className="absolute inset-0"
            style={{ backgroundColor: 'rgba(34, 27, 23, 0.38)' }}
            onPress={() => setSwapCandidateId(null)}
          />
          <View
            className="bg-base px-5 pt-2"
            style={{
              maxHeight: screenH * 0.72,
              paddingBottom: Math.max(insets.bottom, 16) + 8,
              borderTopLeftRadius: 28,
              borderTopRightRadius: 28,
              shadowColor: '#000',
              shadowOpacity: 0.16,
              shadowRadius: 18,
              shadowOffset: { width: 0, height: -5 },
            }}
          >
            <View className="items-center pb-4 pt-1"><View className="h-1 w-10 rounded-full bg-hairline" /></View>
            <View className="flex-row items-start justify-between">
              <View className="flex-1 pr-4">
                <Text className="text-[22px] font-extrabold text-ink">{t('trip.swapTitle')}</Text>
                <Text className="mt-1 text-[14px] text-subtle">{t('trip.swapHint')}</Text>
              </View>
              <Pressable
                onPress={() => setSwapCandidateId(null)}
                hitSlop={10}
                className="h-9 w-9 items-center justify-center rounded-full bg-card"
              >
                <Ionicons name="close" size={20} color={colors.subtle} />
              </Pressable>
            </View>

            <View className="mt-4 flex-row items-center rounded-xl2 bg-primarySoft p-3" style={{ borderRadius: 18 }}>
              <SpotThumb emoji={swapCandidate.emoji} category={swapCandidate.category} size={46} radius={12} photoUrl={swapCandidate.photoUrl} />
              <View className="ml-3 flex-1">
                <Text className="text-[15px] font-bold text-ink" numberOfLines={1}>{spotDisplayName(swapCandidate, i18n.language)}</Text>
                <Text className="mt-0.5 text-[12px] text-subtle">{spotDisplayArea(swapCandidate, i18n.language)}</Text>
              </View>
            </View>

            <ScrollView className="mt-3" showsVerticalScrollIndicator={false}>
              {trip.days.map((day, dayIndex) => {
                const daySpots = resolveSpots(day.spotIds);
                if (daySpots.length === 0) return null;
                return (
                  <View key={`swap-day-${dayIndex}`} className="mb-3">
                    <Text className="mb-1.5 text-[13px] font-bold text-subtle">{t('trip.day', { n: dayIndex + 1 })}</Text>
                    {daySpots.map((target) => (
                      <Pressable
                        key={target.id}
                        onPress={() => {
                          swapTripSpot(trip.id, swapCandidate.id, dayIndex, target.id);
                          setSwapCandidateId(null);
                          setTab(dayIndex);
                        }}
                        className="mb-2 flex-row items-center rounded-xl2 bg-card p-2.5"
                        style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
                      >
                        <SpotThumb emoji={target.emoji} category={target.category} size={42} radius={10} photoUrl={target.photoUrl} />
                        <Text className="ml-3 flex-1 text-[14px] font-semibold text-ink" numberOfLines={1}>
                          {t('trip.swapWith', { name: spotDisplayName(target, i18n.language) })}
                        </Text>
                        <Ionicons name="swap-horizontal" size={19} color={colors.primary} />
                      </Pressable>
                    ))}
                  </View>
                );
              })}
            </ScrollView>
          </View>
        </View>
      )}
      {startTimePickerDay != null && (
        <View className="absolute inset-0 justify-end" style={{ zIndex: 100 }}>
          <Pressable
            className="absolute inset-0"
            style={{ backgroundColor: 'rgba(34, 27, 23, 0.38)' }}
            onPress={() => { if (!replanningStart) setStartTimePickerDay(null); }}
          />
          <View
            className="bg-base px-5 pt-2"
            style={{
              paddingBottom: Math.max(insets.bottom, 16) + 8,
              borderTopLeftRadius: 28,
              borderTopRightRadius: 28,
              shadowColor: '#000',
              shadowOpacity: 0.16,
              shadowRadius: 18,
              shadowOffset: { width: 0, height: -5 },
            }}
          >
            <View className="items-center pb-4 pt-1">
              <View className="h-1 w-10 rounded-full bg-hairline" />
            </View>
            <View className="flex-row items-start justify-between">
              <View className="flex-1 pr-4">
                <Text className="text-[22px] font-extrabold text-ink">
                  {startTimePickerDay == null ? '' : t('trip.dayStartTitle', { n: startTimePickerDay + 1 })}
                </Text>
                <Text className="mt-1 text-[14px] text-subtle">{t('trip.dayStartHint')}</Text>
              </View>
              <Pressable
                onPress={() => setStartTimePickerDay(null)}
                disabled={replanningStart}
                hitSlop={10}
                className="h-9 w-9 items-center justify-center rounded-full bg-card"
              >
                <Ionicons name="close" size={20} color={colors.subtle} />
              </Pressable>
            </View>
            <View
              className="mt-5 flex-row items-center justify-center rounded-xl2 bg-card px-4 py-5"
              style={{ borderRadius: 20, borderWidth: 1, borderColor: colors.hairline, gap: 24 }}
            >
              <Pressable
                onPress={() => setPendingStartMinutes((value) => Math.max(0, value - 30))}
                disabled={pendingStartMinutes <= 0}
                accessibilityRole="button"
                accessibilityLabel={t('trip.startEarlier')}
                className="h-12 w-12 items-center justify-center rounded-full bg-base"
                style={{ borderWidth: 1, borderColor: colors.hairline, opacity: pendingStartMinutes <= 0 ? 0.35 : 1 }}
              >
                <Ionicons name="remove" size={24} color={colors.ink} />
              </Pressable>
              <View className="items-center" style={{ minWidth: 132 }}>
                <Text
                  className="text-[42px] font-extrabold text-ink"
                  style={{ fontVariant: ['tabular-nums'], letterSpacing: -1 }}
                >
                  {formatStartTime(pendingStartMinutes)}
                </Text>
                <Text className="mt-1 text-[12px] font-medium text-subtle">{t('trip.thirtyMinuteSteps')}</Text>
              </View>
              <Pressable
                onPress={() => setPendingStartMinutes((value) => Math.min(1410, value + 30))}
                disabled={pendingStartMinutes >= 1410}
                accessibilityRole="button"
                accessibilityLabel={t('trip.startLater')}
                className="h-12 w-12 items-center justify-center rounded-full bg-base"
                style={{ borderWidth: 1, borderColor: colors.hairline, opacity: pendingStartMinutes >= 1410 ? 0.35 : 1 }}
              >
                <Ionicons name="add" size={24} color={colors.ink} />
              </Pressable>
            </View>
            <Pressable
              onPress={applyDayStart}
              disabled={replanningStart}
              className="mt-4 h-[54px] items-center justify-center rounded-full bg-primary"
              style={{ opacity: replanningStart ? 0.72 : 1 }}
            >
              {replanningStart ? (
                <ActivityIndicator color="#FFF" />
              ) : (
                <Text className="text-[16px] font-bold text-white">{t('trip.applyDayStart')}</Text>
              )}
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}
