import { Ionicons } from '@expo/vector-icons';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Modal, Platform, Pressable, ScrollView, SectionList, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CtaButton } from '../../src/components/CtaButton';
import { NavRow } from '../../src/components/NavRow';
import { PlanningOverlay } from '../../src/components/PlanningOverlay';
import { ImportLimitSheet } from '../../src/components/ImportLimitSheet';
import { ScrollPicker } from '../../src/components/ScrollPicker';
import { SpotThumb } from '../../src/components/SpotThumb';
import type { PlanId } from '../../src/config';
import { spotDisplayArea, spotDisplayName, type Category, type Spot } from '../../src/data/spots';
import type { MustVisit } from '../../src/data/trips';
import { groupSpotsByCountry, type CountryGroup } from '../../src/lib/countryFromCoords';
import { calendarDayDiff, dateToDow, localDateKey } from '../../src/lib/date';
import { showRewardedAd } from '../../src/lib/rewardedAds';
import { canCreateTrip, canWatchRewardedTrip, getActivePlan, grantRewardedTrips, recordTrip } from '../../src/lib/usage';
import { useApp } from '../../src/store/AppStore';
import { colors, fonts } from '../../src/theme/colors';

const DOW_JA = ['月', '火', '水', '木', '金', '土', '日'];
const DOW_EN = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

const ALL_GENRES: Category[] = [
  'Cafe', 'Food', 'Bar', 'Sight', 'Temple', 'Nature', 'Shop', 'Wellness', 'Lodging', 'Play', 'Area', 'Other',
];

function isFullDaySpot(spot: Spot): boolean {
  return spot.category === 'Play' && (spot.dwell ?? 0) >= 240;
}

function startOfDay(date: Date): Date {
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d;
}

/** Find closed days within the trip window for a spot. */
function closedDaysDuringTrip(
  spot: Spot,
  startDate: Date | null,
  numDays: number,
): { dow: number; dayIndex: number }[] {
  if (!startDate || !spot.openingHours) return [];
  const result: { dow: number; dayIndex: number }[] = [];
  for (let d = 0; d < numDays; d++) {
    const tripDate = new Date(startDate);
    tripDate.setDate(tripDate.getDate() + d);
    const dow = dateToDow(tripDate);
    const entry = spot.openingHours.find((h) => h.day === dow);
    if (entry?.closed) result.push({ dow, dayIndex: d });
  }
  return result;
}

export default function NewTripWizard() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const isJa = i18n.language === 'ja';
  const { savedSpotIds, spots, lists, createTrip, deleteTrip } = useApp();

  // ── Shared state across steps ─────────────────────────────────────────
  const [step, setStep] = useState(0); // 0, 1, 2

  // Step 1
  const [country, setCountry] = useState<string | null>(null);
  const [numDays, setNumDays] = useState(3);
  const [startDate, setStartDate] = useState<Date | null>(null);

  // Step 2
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [viewMode, setViewMode] = useState<'list' | 'area'>('area');
  const [genre, setGenre] = useState<Category | null>(null); // null = all

  // Step 3
  // mustVisit: spotId → kind (reserved with date/time, or must-go without)
  type MustEntry = { kind: 'reserved'; dayIndex?: number; timeMinutes?: number } | { kind: 'mustGo' };
  const [mustVisit, setMustVisit] = useState<Map<string, MustEntry>>(new Map());
  const [lodgingIds, setLodgingIds] = useState<string[]>([]);
  const [lodgingPickerVisible, setLodgingPickerVisible] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [limitSheetVisible, setLimitSheetVisible] = useState(false);
  const [rewardBusy, setRewardBusy] = useState(false);
  const [rewardError, setRewardError] = useState<string | null>(null);
  const [limitPlan, setLimitPlan] = useState<PlanId>('free');
  const [rewardEnabled, setRewardEnabled] = useState(false);

  // ── Derived data ──────────────────────────────────────────────────────

  const saved = useMemo(
    () => spots.filter((s) => savedSpotIds.includes(s.id)),
    [spots, savedSpotIds],
  );

  const countryGroups = useMemo(() => groupSpotsByCountry(saved), [saved]);

  // Spots filtered by selected country
  const countrySpots = useMemo(() => {
    if (!country) return saved;
    const group = countryGroups.find((g) => g.info.code === country);
    return group?.spots ?? [];
  }, [country, countryGroups, saved]);

  // For step 2: group by area for section list
  const areaGroups = useMemo(() => {
    let filtered = countrySpots;
    if (genre) filtered = filtered.filter((s) => s.category === genre);
    const map = new Map<string, Spot[]>();
    for (const s of filtered) {
      const key = s.area || 'Other';
      const arr = map.get(key) ?? [];
      arr.push(s);
      map.set(key, arr);
    }
    return [...map.entries()].map(([area, data]) => ({
      title: area,
      displayTitle: data[0] ? spotDisplayArea(data[0], i18n.language) : area,
      data,
    }));
  }, [countrySpots, genre, i18n.language]);

  const selectedIds = useMemo(
    () => Object.entries(picked).filter(([, v]) => v).map(([k]) => k),
    [picked],
  );

  const selectedSpots = useMemo(
    () => selectedIds.map((id) => spots.find((s) => s.id === id)).filter(Boolean) as Spot[],
    [selectedIds, spots],
  );

  // Lodging options from selected spots
  const lodgingOptions = useMemo(
    () => selectedSpots.filter((s) => s.category === 'Lodging'),
    [selectedSpots],
  );

  // ── Navigation ────────────────────────────────────────────────────────

  const goBack = () => {
    if (step === 0) router.back();
    else setStep(step - 1);
  };
  const goNext = () => setStep(step + 1);

  const submit = useCallback(async (skipQuotaCheck = false) => {
    if (planning) return;
    // Lodging anchors days but is never a stop, so this would be an empty trip.
    if (selectedIds.every((id) => lodgingIds.includes(id))) {
      Alert.alert(t('wizard.onlyLodging'));
      return;
    }
    // Fix #2: Pre-check quota gate without consuming it yet.
    if (!skipQuotaCheck) {
      const allowed = await canCreateTrip();
      if (!allowed) {
        const [plan, canReward] = await Promise.all([getActivePlan(), canWatchRewardedTrip()]);
        setLimitPlan(plan);
        setRewardEnabled(canReward);
        setRewardError(null);
        setLimitSheetVisible(true);
        return;
      }
    }
    setPlanning(true);
    const planningStartedAt = Date.now();
    try {
      const mustArr: MustVisit[] = [...mustVisit.entries()].map(([spotId, entry]) => ({
        spotId,
        dayIndex: entry.kind === 'reserved' ? entry.dayIndex : undefined,
        timeMinutes: entry.kind === 'reserved' ? entry.timeMinutes : undefined,
      }));
      const constraints = {
        mustVisit: mustArr,
        startDate: startDate ? localDateKey(startDate) : undefined,
        lodgingSpotId: lodgingIds.length > 0 ? lodgingIds[0] : undefined,
        lodgingSpotIds: lodgingIds.length > 0 ? lodgingIds : undefined,
      };

      const group = countryGroups.find((g) => g.info.code === country);
      const countryName = isJa ? (group?.info.nameJa ?? '') : (group?.info.name ?? group?.info.nameJa ?? '');
      const title = t('wizard.tripTitle', { country: countryName, count: numDays });
      const id = await createTrip(title, selectedIds, numDays, constraints);
      // Fix #2: Consume quota only after successful generation.
      const recorded = await recordTrip();
      if (!recorded) {
        deleteTrip(id);
        const [plan, canReward] = await Promise.all([getActivePlan(), canWatchRewardedTrip()]);
        setLimitPlan(plan);
        setRewardEnabled(canReward);
        setLimitSheetVisible(true);
        return;
      }
      // Keep the first-build animation long enough to communicate that the
      // app is arranging spots, route, and schedule—even when planning is fast.
      const remainingAnimationMs = 2800 - (Date.now() - planningStartedAt);
      if (remainingAnimationMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, remainingAnimationMs));
      }
      router.replace(`/trip/${id}`);
    } catch (err) {
      // Fix #2: Surface generation errors to the user.
      console.warn('Trip generation failed:', err);
      Alert.alert(t('wizard.generateError'));
    } finally {
      setPlanning(false);
    }
  }, [planning, mustVisit, startDate, lodgingIds, countryGroups, country, isJa, numDays, selectedIds, createTrip, deleteTrip, router, t]);

  const watchAdForTrip = useCallback(async () => {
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
        await submit(true);
      } catch (error) {
        console.warn('[trip] failed to grant rewarded trip', error);
        setRewardError(t('import.rewardAdError'));
      }
    } else if (result === 'unavailable') {
      setRewardError(t('import.rewardAdError'));
    }
    setRewardBusy(false);
  }, [rewardBusy, submit, t]);

  const togglePick = (id: string) => {
    const wasSelected = !!picked[id];
    if (wasSelected) {
      // Deselecting: also remove from lodgingIds and mustVisit
      setPicked((p) => ({ ...p, [id]: false }));
      setLodgingIds((prev) => prev.filter((lid) => lid !== id));
      setMustVisit((prev) => {
        if (!prev.has(id)) return prev;
        const next = new Map(prev);
        next.delete(id);
        return next;
      });
      return;
    }
    // Selecting: check if it's a lodging spot → prompt
    const spot = spots.find((s) => s.id === id);
    if (spot?.category === 'Lodging') {
      Alert.alert(
        t('wizard.lodgingPromptTitle'),
        t('wizard.lodgingPromptBody'),
        [
          {
            text: t('wizard.lodgingKeepAsSpot'),
            style: 'cancel',
            onPress: () => setPicked((p) => ({ ...p, [id]: true })),
          },
          {
            text: t('wizard.lodgingSetAsHotel'),
            onPress: () => {
              setPicked((p) => ({ ...p, [id]: true }));
              setLodgingIds((prev) => prev.includes(id) ? prev : [...prev, id]);
            },
          },
        ],
      );
      return;
    }
    setPicked((p) => ({ ...p, [id]: true }));
  };

  const toggleMust = (id: string) =>
    setMustVisit((prev) => {
      const next = new Map(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.set(id, { kind: 'mustGo' });
      }
      return next;
    });

  const setMustKind = (id: string, kind: 'reserved' | 'mustGo') =>
    setMustVisit((prev) => {
      const next = new Map(prev);
      if (kind === 'reserved') {
        // Store what the picker shows, so leaving it untouched still reserves it.
        const spot = spots.find((s) => s.id === id);
        if (next.get(id)?.kind !== 'reserved') {
          next.set(id, {
            kind: 'reserved', dayIndex: 0,
            timeMinutes: spot && isFullDaySpot(spot) ? undefined : 12 * 60,
          });
        }
      } else {
        next.set(id, { kind: 'mustGo' });
      }
      return next;
    });

  // Select all spots from a list
  const selectList = (spotIds: string[]) => {
    // If all already selected, deselect; otherwise select all
    const allOn = spotIds.every((id) => picked[id]);
    setPicked((p) => {
      const next = { ...p };
      for (const id of spotIds) next[id] = !allOn;
      return next;
    });
    if (allOn) {
      // Same cleanup as deselecting one spot in togglePick.
      setLodgingIds((prev) => prev.filter((id) => !spotIds.includes(id)));
      setMustVisit((prev) => new Map([...prev].filter(([id]) => !spotIds.includes(id))));
    }
  };

  // ── Renderers ─────────────────────────────────────────────────────────

  const renderStep1 = () => {
    const canNext = country != null;
    return (
      <View className="flex-1 px-5">
        {/* Country selection */}
        <Text style={{ fontFamily: fonts.serif, fontSize: 24, color: colors.ink, marginTop: 16 }}>
          {t('wizard.whereToGo')}
        </Text>
        <View style={{ gap: 10, marginTop: 16 }}>
          {countryGroups.length === 0 ? (
            <View style={{ alignItems: 'center', paddingTop: 40, paddingHorizontal: 40 }}>
              <Ionicons name="location-outline" size={48} color={colors.hairline} />
              <Text style={{ fontSize: 16, fontWeight: '600', color: colors.subtle, marginTop: 12, textAlign: 'center' }}>
                {t('wizard.noSpots')}
              </Text>
            </View>
          ) : (
            countryGroups.map((g) => (
              <CountryRow
                key={g.info.code}
                group={g}
                selected={country === g.info.code}
                onPress={() => setCountry(g.info.code)}
                isJa={isJa}
              />
            ))
          )}
        </View>

        {/* Day count */}
        <Text style={{ fontFamily: fonts.serif, fontSize: 24, color: colors.ink, marginTop: 24 }}>
          {t('wizard.howManyDays')}
        </Text>
        <View style={{ alignItems: 'center', marginTop: 4 }}>
          <ScrollPicker min={1} max={30} value={numDays} onChange={setNumDays} />
        </View>

        {/* When */}
        <Text style={{ fontFamily: fonts.serif, fontSize: 24, color: colors.ink, marginTop: 24 }}>
          {t('wizard.whenToGo')}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: 12, gap: 10 }}>
          <Ionicons name="calendar-outline" size={20} color={colors.subtle} />
          <DateTimePicker
            value={startDate ?? new Date()}
            mode="date"
            display="compact"
            minimumDate={new Date()}
            themeVariant="light"
            onValueChange={(_e, date) => { if (!date) return; setStartDate(date); }}
            style={{ height: 44, minWidth: 100 }}
          />
          {startDate ? (
            <Pressable hitSlop={12} onPress={() => setStartDate(null)}>
              <Ionicons name="close-circle" size={22} color={colors.subtle} />
            </Pressable>
          ) : (
            <Text style={{ fontSize: 14, color: colors.subtle }}>
              {t('wizard.undecided')}
            </Text>
          )}
        </View>

        {/* Spacer + CTA pinned to bottom */}
        <View style={{ flex: 1 }} />
        <CtaButton
          label={t('wizard.next')}
          variant={canNext ? 'primary' : 'disabled'}
          onPress={canNext ? goNext : undefined}
        />
        <View style={{ height: 20 }} />
      </View>
    );
  };

  const renderStep2 = () => {
    const count = selectedIds.length;
    return (
      <View className="flex-1">
        {/* Header */}
        <View className="flex-row items-center justify-between px-5">
          <Text style={{ fontFamily: fonts.serif, fontSize: 24, color: colors.ink }}>
            {t('wizard.pickSpots')}
          </Text>
          <Text style={{ fontSize: 14, color: colors.subtle }}>
            {t('wizard.selecting', { count })}
          </Text>
        </View>

        {/* Toggle: list / area */}
        <View className="mt-3 flex-row px-5" style={{ gap: 8 }}>
          {(['list', 'area'] as const).map((m) => {
            const active = viewMode === m;
            return (
              <Pressable
                key={m}
                onPress={() => setViewMode(m)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  paddingHorizontal: 14,
                  height: 36,
                  borderRadius: 999,
                  backgroundColor: active ? colors.ink : colors.card,
                  borderWidth: active ? 0 : 1,
                  borderColor: colors.hairline,
                }}
              >
                <Ionicons
                  name={m === 'list' ? 'list-outline' : 'location-outline'}
                  size={15}
                  color={active ? '#FFF' : colors.subtle}
                />
                <Text style={{ marginLeft: 4, fontSize: 14, fontWeight: '600', color: active ? '#FFF' : colors.subtle }}>
                  {t(`wizard.${m}`)}
                </Text>
              </Pressable>
            );
          })}
        </View>

        {viewMode === 'area' && (
          /* Genre chips */
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            className="mt-3"
            style={{ flexGrow: 0, maxHeight: 40 }}
            contentContainerStyle={{ paddingHorizontal: 20, gap: 8, alignItems: 'center' }}
          >
            <GenreChip label={t('wizard.allGenres')} active={genre === null} onPress={() => setGenre(null)} />
            {ALL_GENRES.map((g) => (
              <GenreChip
                key={g}
                label={isJa ? t(`home.cat.${g}`) : g}
                active={genre === g}
                onPress={() => setGenre(g === genre ? null : g)}
                icon={g}
              />
            ))}
          </ScrollView>
        )}

        {/* Spot list */}
        {viewMode === 'area' && areaGroups.length === 0 ? (
          <View style={{ alignItems: 'center', paddingTop: 60, paddingHorizontal: 40 }}>
            <Ionicons name="location-outline" size={48} color={colors.hairline} />
            <Text style={{ fontSize: 16, fontWeight: '600', color: colors.subtle, marginTop: 12, textAlign: 'center' }}>
              {t('wizard.noSpots')}
            </Text>
          </View>
        ) : viewMode === 'area' ? (
          <SectionList
            sections={areaGroups}
            className="mt-2 flex-1"
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 100 }}
            keyExtractor={(item) => item.id}
            showsVerticalScrollIndicator={false}
            stickySectionHeadersEnabled={false}
            renderSectionHeader={({ section }) => (
              <Text style={{ fontSize: 14, fontWeight: '700', color: colors.subtle, marginTop: 16, marginBottom: 6 }}>
                {section.displayTitle}
              </Text>
            )}
            renderItem={({ item }) => (
              <SpotCheckRow
                spot={item}
                selected={!!picked[item.id]}
                onPress={() => togglePick(item.id)}
                startDate={startDate}
                numDays={numDays}
                isJa={isJa}
                t={t}
              />
            )}
          />
        ) : (
          <ScrollView className="mt-2 flex-1 px-5" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 100 }}>
            {(() => {
              const filtered = lists.filter((l) => l.spotIds.some((sid) => countrySpots.some((s) => s.id === sid)));
              if (filtered.length === 0) {
                return (
                  <View style={{ alignItems: 'center', paddingTop: 60 }}>
                    <Ionicons name="folder-open-outline" size={48} color={colors.hairline} />
                    <Text style={{ fontSize: 16, fontWeight: '600', color: colors.subtle, marginTop: 12 }}>
                      {t('wizard.noLists')}
                    </Text>
                    <Text style={{ fontSize: 14, color: colors.subtle, marginTop: 4, textAlign: 'center', paddingHorizontal: 40 }}>
                      {t('wizard.noListsSub')}
                    </Text>
                  </View>
                );
              }
              return filtered.map((l) => {
                const listSpots = l.spotIds.filter((sid) => countrySpots.some((s) => s.id === sid));
                const allOn = listSpots.every((sid) => picked[sid]);
                return (
                  <Pressable
                    key={l.id}
                    onPress={() => selectList(listSpots)}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      padding: 14,
                      marginBottom: 10,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: allOn ? colors.primary : colors.hairline,
                      backgroundColor: colors.card,
                    }}
                  >
                    <Text style={{ fontSize: 22 }}>{l.emoji}</Text>
                    <View style={{ marginLeft: 12, flex: 1 }}>
                      <Text style={{ fontSize: 16, fontWeight: '600', color: colors.ink }}>{l.name}</Text>
                      <Text style={{ fontSize: 13, color: colors.subtle, marginTop: 2 }}>{t('lists.spotsCount', { count: listSpots.length })}</Text>
                    </View>
                    <Ionicons
                      name={allOn ? 'checkmark-circle' : 'ellipse-outline'}
                      size={24}
                      color={allOn ? colors.primary : colors.hairline}
                    />
                  </Pressable>
                );
              });
            })()}
          </ScrollView>
        )}

        {/* Fixed CTA at bottom */}
        <View
          style={{
            position: 'absolute',
            bottom: 0,
            left: 0,
            right: 0,
            paddingHorizontal: 20,
            paddingBottom: 34,
            paddingTop: 12,
            backgroundColor: colors.base,
          }}
        >
          <CtaButton
            label={count > 0 ? t('wizard.nextCount', { count }) : t('wizard.next')}
            variant={count > 0 ? 'primary' : 'disabled'}
            onPress={count > 0 ? goNext : undefined}
          />
        </View>
      </View>
    );
  };

  const renderStep3 = () => (
    <ScrollView className="flex-1 px-5" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 40 }}>
      <Text style={{ fontFamily: fonts.serif, fontSize: 24, color: colors.ink, marginTop: 16 }}>
        {t('wizard.tellMore')}
      </Text>
      <Text style={{ fontSize: 14, color: colors.subtle, marginTop: 4 }}>
        {t('wizard.skipAll')}
      </Text>

      {/* Must-visit */}
      <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink, marginTop: 28 }}>
        {t('wizard.mustVisitTitle')}
      </Text>
      <View style={{ gap: 8, marginTop: 12 }}>
        {selectedSpots.map((s) => {
          const isFullDay = isFullDaySpot(s);
          const on = mustVisit.has(s.id);
          const entry = mustVisit.get(s.id);
          const isReserved = entry?.kind === 'reserved';
          return (
            <View key={s.id}>
              <Pressable
                onPress={() => toggleMust(s.id)}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  padding: 12,
                  borderRadius: 16,
                  borderWidth: 1,
                  borderColor: on ? colors.primary : colors.hairline,
                  backgroundColor: colors.card,
                  borderBottomLeftRadius: on ? 0 : 16,
                  borderBottomRightRadius: on ? 0 : 16,
                }}
              >
                <Ionicons
                  name={on ? 'checkbox' : 'square-outline'}
                  size={22}
                  color={on ? colors.primary : colors.hairline}
                />
                <Text style={{ marginLeft: 10, fontSize: 16, color: colors.ink, flex: 1 }} numberOfLines={1}>
                  {spotDisplayName(s, i18n.language)}
                </Text>
                {isFullDay && (
                  <Text style={{ fontSize: 13, color: colors.primary, fontWeight: '600' }}>
                    {t('wizard.fullDay')}
                  </Text>
                )}
              </Pressable>

              {/* Kind toggle + datetime picker */}
              {on && (
                <View
                  style={{
                    padding: 12,
                    borderWidth: 1,
                    borderTopWidth: 0,
                    borderColor: colors.primary,
                    borderBottomLeftRadius: 16,
                    borderBottomRightRadius: 16,
                    backgroundColor: colors.card,
                    gap: 10,
                  }}
                >
                  {/* Reserved / Must-go toggle */}
                  <View style={{ flexDirection: 'row', gap: 8 }}>
                    {(['reserved', 'mustGo'] as const).map((k) => {
                      const active = entry?.kind === k;
                      return (
                        <Pressable
                          key={k}
                          onPress={() => setMustKind(s.id, k)}
                          style={{
                            flex: 1,
                            height: 36,
                            borderRadius: 10,
                            alignItems: 'center',
                            justifyContent: 'center',
                            backgroundColor: active ? colors.primary : colors.card,
                            borderWidth: active ? 0 : 1,
                            borderColor: colors.hairline,
                          }}
                        >
                          <Text style={{ fontSize: 14, fontWeight: '600', color: active ? '#FFF' : colors.subtle }}>
                            {k === 'reserved' ? t('wizard.reserved') : t('wizard.mustGo')}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>

                  {/* Datetime picker — only for reserved */}
                  {isReserved && (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="calendar-outline" size={16} color={colors.subtle} />
                      <DateTimePicker
                        value={(() => {
                          // Fix #11: Use start-of-today when no startDate, so
                          // late-night usage doesn't shift day indexes.
                          const today = new Date();
                          today.setHours(0, 0, 0, 0);
                          const base = startDate ?? today;
                          const d = new Date(base);
                          if (entry.dayIndex != null) d.setDate(base.getDate() + entry.dayIndex);
                          if (entry.timeMinutes != null) {
                            d.setHours(Math.floor(entry.timeMinutes / 60), entry.timeMinutes % 60, 0, 0);
                          } else {
                            d.setHours(12, 0, 0, 0);
                          }
                          return d;
                        })()}
                        mode={isFullDay ? 'date' : 'datetime'}
                        display="compact"
                        minuteInterval={30}
                        minimumDate={startOfDay(startDate ?? new Date())}
                        maximumDate={(() => {
                          const d = new Date(startDate ?? new Date());
                          d.setDate(d.getDate() + numDays - 1);
                          d.setHours(23, 59, 0, 0);
                          return d;
                        })()}
                        themeVariant="light"
                        style={{ height: 44, minWidth: 140 }}
                        onValueChange={(_e, date) => {
                          if (!date) return;
                          // Fix #11: Use start-of-today when no startDate
                          const todayBase = new Date();
                          todayBase.setHours(0, 0, 0, 0);
                          const base = startDate ?? todayBase;
                          const dayIndex = calendarDayDiff(date, base);
                          const timeMinutes = isFullDay ? undefined : date.getHours() * 60 + date.getMinutes();
                          const spotId = s.id;
                          setMustVisit((prev) => {
                            const next = new Map(prev);
                            next.set(spotId, { kind: 'reserved', dayIndex: Math.max(0, Math.min(dayIndex, numDays - 1)), timeMinutes });
                            return next;
                          });
                        }}
                      />
                    </View>
                  )}
                </View>
              )}
            </View>
          );
        })}
      </View>

      {/* Lodging — read-only summary; change via modal */}
      {lodgingIds.length > 0 ? (
        <View style={{ marginTop: 28 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>
              {t('wizard.lodging')}
            </Text>
            <Pressable onPress={() => setLodgingPickerVisible(true)} hitSlop={8}>
              <Text style={{ fontSize: 14, fontWeight: '600', color: colors.primary }}>
                {t('wizard.lodgingChange')}
              </Text>
            </Pressable>
          </View>
          <View style={{ gap: 6, marginTop: 10 }}>
            {lodgingIds.map((lid) => {
              const s = spots.find((sp) => sp.id === lid);
              if (!s) return null;
              return (
                <View key={lid} style={{ flexDirection: 'row', alignItems: 'center', padding: 12, borderRadius: 16, borderWidth: 1, borderColor: colors.primary, backgroundColor: colors.card }}>
                  <Ionicons name="bed-outline" size={18} color={colors.primary} />
                  <Text style={{ marginLeft: 10, fontSize: 16, color: colors.ink, flex: 1 }} numberOfLines={1}>
                    {spotDisplayName(s, i18n.language)}
                  </Text>
                </View>
              );
            })}
          </View>
        </View>
      ) : lodgingOptions.length > 0 ? (
        <View style={{ marginTop: 28 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 14, color: colors.subtle, flex: 1 }}>
              {t('wizard.lodgingHint')}
            </Text>
            <Pressable onPress={() => setLodgingPickerVisible(true)} hitSlop={8}>
              <Text style={{ fontSize: 14, fontWeight: '600', color: colors.primary }}>
                {t('wizard.lodgingSet')}
              </Text>
            </Pressable>
          </View>
        </View>
      ) : null}

      {/* Lodging picker modal */}
      <Modal visible={lodgingPickerVisible} animationType="slide" transparent>
        <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.3)' }}>
          <View style={{ backgroundColor: colors.base, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 20, paddingBottom: Math.max(insets.bottom, 20) + 12, maxHeight: '60%' }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
              <Text style={{ fontSize: 18, fontWeight: '700', color: colors.ink }}>{t('wizard.lodging')}</Text>
              <Pressable onPress={() => setLodgingPickerVisible(false)} hitSlop={8}>
                <Ionicons name="close" size={24} color={colors.ink} />
              </Pressable>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              {lodgingOptions.map((s) => {
                const on = lodgingIds.includes(s.id);
                return (
                  <Pressable
                    key={s.id}
                    onPress={() => setLodgingIds((prev) =>
                      prev.includes(s.id) ? prev.filter((lid) => lid !== s.id) : [...prev, s.id],
                    )}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      padding: 12,
                      marginBottom: 8,
                      borderRadius: 16,
                      borderWidth: 1,
                      borderColor: on ? colors.primary : colors.hairline,
                      backgroundColor: colors.card,
                    }}
                  >
                    <Ionicons
                      name={on ? 'checkbox' : 'square-outline'}
                      size={22}
                      color={on ? colors.primary : colors.hairline}
                    />
                    <Text style={{ marginLeft: 10, fontSize: 16, color: colors.ink, flex: 1 }} numberOfLines={1}>
                      {spotDisplayName(s, i18n.language)}
                    </Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          </View>
        </View>
      </Modal>

      <View style={{ height: 24 }} />
      {planning ? (
        <View style={{ height: 56, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator size="small" color={colors.primary} />
        </View>
      ) : (
        <CtaButton label={t('wizard.createPlan')} onPress={() => void submit()} />
      )}
    </ScrollView>
  );

  // ── Main render ───────────────────────────────────────────────────────

  const insets = useSafeAreaInsets();

  return (
    <View className="flex-1 bg-base" style={{ paddingTop: insets.top, paddingBottom: insets.bottom }}>
      <View className="px-4">
        <NavRow
          progress={(step + 1) / 3}
          onBack={goBack}
        />
      </View>
      {step === 0 && renderStep1()}
      {step === 1 && renderStep2()}
      {step === 2 && renderStep3()}
      {planning && <PlanningOverlay />}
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
        onReward={() => void watchAdForTrip()}
        onUpgrade={() => {
          setLimitSheetVisible(false);
          router.push(limitPlan === 'free' ? '/paywall' : '/paywall?tier=premium_plus');
        }}
      />
    </View>
  );
}

// ── Sub-components ────────────────────────────────────────────────────────

function CountryRow({ group, selected, onPress, isJa }: { group: CountryGroup; selected: boolean; onPress: () => void; isJa: boolean }) {
  return (
    <Pressable
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 16,
        height: 56,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.hairline,
        backgroundColor: colors.card,
      }}
    >
      <Text style={{ fontSize: 22 }}>{group.info.flag}</Text>
      <Text style={{ marginLeft: 12, fontSize: 16, fontWeight: '500', color: colors.ink, flex: 1 }}>
        {isJa ? (group.info.nameJa ?? group.info.name) : (group.info.name ?? group.info.nameJa)} ({group.spots.length})
      </Text>
      <Ionicons
        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
        size={24}
        color={selected ? colors.primary : colors.hairline}
      />
    </Pressable>
  );
}

function GenreChip({
  label,
  active,
  onPress,
  icon,
}: {
  label: string;
  active: boolean;
  onPress: () => void;
  icon?: Category;
}) {
  const GENRE_ICON: Partial<Record<Category, string>> = {
    Cafe: '☕️', Food: '🍜', Bar: '🍶', Sight: '📸', Temple: '⛩️',
    Nature: '🌳', Shop: '🛍️', Wellness: '♨️', Lodging: '🏨', Play: '🎢',
  };
  return (
    <Pressable
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 12,
        height: 32,
        borderRadius: 999,
        backgroundColor: active ? colors.ink : colors.card,
        borderWidth: active ? 0 : 1,
        borderColor: colors.hairline,
      }}
    >
      {icon && GENRE_ICON[icon] && (
        <Text style={{ fontSize: 13, marginRight: 4 }}>{GENRE_ICON[icon]}</Text>
      )}
      <Text style={{ fontSize: 13, fontWeight: '600', color: active ? '#FFF' : colors.subtle }}>
        {label}
      </Text>
    </Pressable>
  );
}

function SpotCheckRow({
  spot,
  selected,
  onPress,
  startDate,
  numDays,
  isJa,
  t,
}: {
  spot: Spot;
  selected: boolean;
  onPress: () => void;
  startDate: Date | null;
  numDays: number;
  isJa: boolean;
  t: (key: string, opts?: Record<string, unknown>) => string;
}) {
  const closedDays = closedDaysDuringTrip(spot, startDate, numDays);
  return (
    <Pressable
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        padding: 10,
        marginBottom: 8,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: selected ? colors.primary : colors.hairline,
        backgroundColor: colors.card,
      }}
    >
      <Ionicons
        name={selected ? 'checkbox' : 'square-outline'}
        size={22}
        color={selected ? colors.primary : colors.hairline}
      />
      <SpotThumb emoji={spot.emoji} category={spot.category} size={40} radius={10} photoUrl={spot.photoUrl} />
      <View style={{ marginLeft: 10, flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }} numberOfLines={1}>
          {spotDisplayName(spot, isJa ? 'ja' : 'en')}
        </Text>
        {closedDays.length > 0 && (
          closedDays.length >= numDays ? (
            <Text style={{ fontSize: 12, color: '#DC2626', fontWeight: '600', marginTop: 2 }}>
              ⚠ {t('wizard.closedAllDays')}
            </Text>
          ) : (
            <Text style={{ fontSize: 12, color: colors.subtle, fontWeight: '500', marginTop: 2 }}>
              {t('wizard.closedPartial', {
                days: closedDays.map((c) => {
                  const dayName = isJa ? DOW_JA[c.dow] : DOW_EN[c.dow];
                  return `${dayName}(Day ${c.dayIndex + 1})`;
                }).join(', '),
              })}
            </Text>
          )
        )}
      </View>
    </Pressable>
  );
}
