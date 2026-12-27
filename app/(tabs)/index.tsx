import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, AppState, Image, Modal, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import MapView, { Marker, PROVIDER_DEFAULT, type Region } from 'react-native-maps';
import Animated, { Easing, runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { FAB } from '../../src/components/FAB';
import { ImportLimitSheet } from '../../src/components/ImportLimitSheet';
import { AuthenticatedImage } from '../../src/components/AuthenticatedImage';
import { SpotThumb } from '../../src/components/SpotThumb';
import { MAP_ENGINE, type PlanId } from '../../src/config';
import { analyzeUrl, type Candidate } from '../../src/lib/importSpot';
import { normalizeShareUrl, peekShareQueue, removeShareUrl } from '../../src/lib/shareQueue';
import { showRewardedAd } from '../../src/lib/rewardedAds';
import { canImport, canWatchRewardedImport, getActivePlan, grantRewardedImports, recordImport } from '../../src/lib/usage';

// MapLibre requires a native module not available in Expo Go.
// Only load it when explicitly enabled — otherwise use a no-op stub.
let MapLibreMap: React.ComponentType<{ spots: any[]; onPressSpot: (id: string) => void }> = () => null;
if (MAP_ENGINE === 'maplibre') {
  try {
    MapLibreMap = require('../../src/components/MapLibreMap').MapLibreMap;
  } catch {
    // native module missing (e.g. Expo Go) — fall through to Apple Maps
  }
}
import { TOKYO_REGION, emojiFor, spotDisplayArea, spotDisplayName, type Category, type Spot } from '../../src/data/spots';

// ---------------------------------------------------------------------------
// Deterministic tile-based map-pin thinning
// ---------------------------------------------------------------------------
// Each spot gets a prominence score; at each zoom z in [3..15] we assign spots
// to Web-Mercator tiles and mark the top-1 per tile. A spot's minVisibleZoom is
// the first zoom where it wins its tile. At run-time, only pins whose
// minVisibleZoom <= currentMapZoom are rendered — the grid/list is unaffected.
//
// Currently OFF (2026-07-04): saved-spot counts are still too small for
// thinning to be useful. Flip to true when dense areas get crowded.
const PIN_THINNING_ENABLED = false;

/** Prominence score for thinning ranking. Higher = more prominent. */
function prominenceScore(s: Spot): number {
  // primary: save count, secondary: rating weighted by log10(userRatingCount+1)
  const secondary = (s.rating ?? 0) * Math.log10((s.userRatingCount ?? 0) + 1);
  return s.saveCount * 1000 + secondary;
}

/** Standard Web-Mercator lat/lng → normalised [0,1) coordinates. */
function toMercator(lat: number, lng: number): { mx: number; my: number } {
  const mx = (lng + 180) / 360;
  const latRad = (lat * Math.PI) / 180;
  const my = (1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2;
  return { mx, my };
}

/**
 * Compute minVisibleZoom for every spot. Returns a Map<spotId, zoom>.
 * O(spots × 13 zoom levels) — fine for a few hundred spots.
 */
function computeMinVisibleZoom(spots: Spot[]): Map<string, number> {
  // Pre-sort by prominence desc, tie-break by id for stability.
  const ranked = spots
    .map((s) => ({
      id: s.id,
      score: prominenceScore(s),
      ...toMercator(s.latitude, s.longitude),
    }))
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));

  const result = new Map<string, number>();

  for (let z = 3; z <= 15; z++) {
    const scale = 1 << z; // 2^z
    // Set of tile keys already claimed by a higher-ranked spot at this zoom.
    const claimed = new Set<string>();
    for (const spot of ranked) {
      if (result.has(spot.id)) {
        // Already assigned at a coarser zoom — mark its tile as claimed so
        // lower-ranked spots can't win it.
        const tx = Math.floor(spot.mx * scale);
        const ty = Math.floor(spot.my * scale);
        claimed.add(`${tx},${ty}`);
        continue;
      }
      const tx = Math.floor(spot.mx * scale);
      const ty = Math.floor(spot.my * scale);
      const key = `${tx},${ty}`;
      if (!claimed.has(key)) {
        // This spot is the top-ranked in its tile at zoom z.
        result.set(spot.id, z);
        claimed.add(key);
      }
    }
  }

  // Spots that never won a tile by z=15 → minVisibleZoom = 16 (only visible at
  // zoom >= 15 via the "show everything" rule or if bookmarked).
  for (const spot of ranked) {
    if (!result.has(spot.id)) result.set(spot.id, 16);
  }

  return result;
}
import { pinFor } from '../../src/data/pinStyle';
import { registerContinueCallback, clearContinueCallback, useApp, useShareProgress } from '../../src/store/AppStore';
import { colors, fonts } from '../../src/theme/colors';

// Lowercase english category label for the editorial v2 cards (cafe / temple / walk).
const CATEGORY_EN: Record<string, string> = {
  Cafe: 'cafe',
  Food: 'food',
  Bar: 'bar',
  Sight: 'sight',
  Temple: 'temple',
  Nature: 'nature',
  Shop: 'shop',
  Wellness: 'wellness',
  Lodging: 'stay',
  Play: 'play',
  Area: 'area',
  Other: 'place',
};

// Genre filter = a flat chip per category present in the saved set (no tree).
const CATEGORY_ORDER: Category[] = ['Cafe', 'Food', 'Bar', 'Sight', 'Temple', 'Nature', 'Shop', 'Wellness', 'Lodging', 'Play', 'Area', 'Other'];
type Genre = 'all' | Category;

// List emojis — same set as the /list/new screen so the in-sheet creator matches.
const LIST_EMOJIS = ['📍', '☕️', '🍜', '🎨', '🌿', '📸', '🍣', '⛩️', '🌆', '♨️'];

function regionForSpots(spots: Pick<Spot, 'latitude' | 'longitude'>[]): Region | null {
  if (spots.length === 0) return null;
  if (spots.length === 1) {
    return {
      latitude: spots[0].latitude,
      longitude: spots[0].longitude,
      latitudeDelta: 0.08,
      longitudeDelta: 0.08,
    };
  }
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const spot of spots) {
    minLat = Math.min(minLat, spot.latitude);
    maxLat = Math.max(maxLat, spot.latitude);
    minLng = Math.min(minLng, spot.longitude);
    maxLng = Math.max(maxLng, spot.longitude);
  }
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    latitudeDelta: Math.max((maxLat - minLat) * 1.35, 0.04),
    longitudeDelta: Math.max((maxLng - minLng) * 1.35, 0.04),
  };
}

export default function Spots() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const { addSpot, getSpot, isSaved, savedSpotIds, lists, spots, spotsLoaded, addSpotToList, createList, isBookmarked } = useApp();

  // Batch of spots just saved via Share Extension — drives the BatchSaveSheet.
  const [savedBatch, setSavedBatch] = useState<Candidate[] | null>(null);
  const [quotaSheetVisible, setQuotaSheetVisible] = useState(false);
  const [quotaWaitingCount, setQuotaWaitingCount] = useState(0);
  const [rewardBusy, setRewardBusy] = useState(false);
  const [rewardError, setRewardError] = useState<string | null>(null);
  const [quotaPlan, setQuotaPlan] = useState<PlanId>('free');
  const [rewardEnabled, setRewardEnabled] = useState(false);

  // Progress pill state is now global (ShareProgressContext in AppStore).
  const { setQueueProgress, setQueueRemaining } = useShareProgress();

  // Ref holding the latest helpers so the processQueue closure (deps []) sees
  // fresh values (e.g. getSpot sees recently added spots for dedup).
  const helpersRef = useRef({ getSpot, addSpot, isSaved, t, router, lang: i18n.language });
  helpersRef.current = { getSpot, addSpot, isSaved, t, router, lang: i18n.language };

  // Guard against concurrent processQueue runs (app foreground fires twice).
  const processingRef = useRef(false);
  const appActiveRef = useRef(AppState.currentState === 'active');
  const restartQueueRef = useRef(false);
  // Expose processQueue for the "Continue" button in the remaining pill.
  const processQueueRef = useRef<() => void>(() => {});

  const watchAdForQueuedImports = async () => {
    if (rewardBusy) return;
    setRewardBusy(true);
    setRewardError(null);
    const result = await showRewardedAd('import');
    if (result === 'earned') {
      try {
        const nextRemaining = await grantRewardedImports(3);
        if (nextRemaining <= 0) {
          setRewardEnabled(false);
          setRewardError(t('trip.rewardLimitReached'));
          setRewardBusy(false);
          return;
        }
        setQuotaSheetVisible(false);
        Alert.alert(t('import.rewardGrantedCount', { count: Math.min(3, nextRemaining) }));
        processQueueRef.current();
      } catch (error) {
        console.warn('[share] failed to grant rewarded imports', error);
        setRewardError(t('import.rewardAdError'));
      }
    } else if (result === 'unavailable') {
      setRewardError(t('import.rewardAdError'));
    }
    setRewardBusy(false);
  };

  // Process URLs queued by the Share Extension when app comes to foreground.
  // Uses chunked processing (SHARE_CHUNK at a time) with per-URL removal.
  const SHARE_CHUNK = 20;

  useEffect(() => {
    const processQueue = async () => {
      if (!appActiveRef.current) return;
      if (processingRef.current) {
        restartQueueRef.current = true;
        return;
      }
      processingRef.current = true;
      restartQueueRef.current = false;
      setQueueRemaining(0);
      setQueueProgress(null);
      try {
        const raw = await peekShareQueue();
        if (raw.length === 0) return;

        // Deduplicate by normalized form before processing.
        const seen = new Set<string>();
        const deduped: string[] = [];
        for (const u of raw) {
          const n = normalizeShareUrl(u);
          if (!seen.has(n)) { seen.add(n); deduped.push(u); }
        }

        const total = Math.min(deduped.length, SHARE_CHUNK);
        const chunk = deduped.slice(0, SHARE_CHUNK);

        setQueueProgress({ done: 0, total });

        const { getSpot: gs, addSpot: as, isSaved: saved, t: tt } = helpersRef.current;
        const batch: Candidate[] = [];
        const savedInBatch = new Set<string>();
        let quotaExhausted = false;
        let failed = 0;
        let unreachable = 0;
        let done = 0;

        for (let i = 0; i < chunk.length; i++) {
          // iOS suspends JavaScript shortly after the app backgrounds. Stop at
          // a durable queue boundary; the untouched URL resumes on foreground.
          if (!appActiveRef.current) break;
          const url = chunk[i];

          try {
            const result = await analyzeUrl(url, gs, { alternatives: false });
            if (result.status === 'found') {
              const cand = result.candidate;
              // Re-saving the same place is idempotent and must not consume a
              // second monthly slot. Keep a local set because React state may
              // not have re-rendered yet when two queued URLs resolve alike.
              const consumesImport = !saved(cand.id) && !savedInBatch.has(cand.id);
              if (consumesImport) {
                const hasQuota = await canImport();
                if (!hasQuota) {
                  quotaExhausted = true;
                  break;
                }
              }
              // Never consume quota or mutate the queue after iOS has moved the
              // app to the background. The untouched URL resumes on foreground.
              if (!appActiveRef.current) break;
              if (consumesImport) {
                if (!(await recordImport())) {
                  quotaExhausted = true;
                  break;
                }
                savedInBatch.add(cand.id);
              }
              // Save immediately with the temporary Places photo. AppStore
              // persists and swaps it to the public URL in the background.
              await as(cand, cand.address, result.source, url, cand.sourceTitle);
              batch.push(cand);
              // Remove from queue — saved successfully (final state)
              await removeShareUrl(url);
              done++;
              setQueueProgress({ done, total, lastName: spotDisplayName(result.candidate, helpersRef.current.lang) });
            } else if (result.status === 'none' && result.message === 'import.error.network') {
              // Couldn't reach the post or our servers: keep the link queued for
              // the next foreground. Try one more link in case only this one is
              // unreachable, then stop.
              unreachable++;
              if (unreachable >= 2) break;
            } else {
              // status === 'none': clean "couldn't identify" — final state, remove
              await removeShareUrl(url);
              // Only report a final failure after the durable queue write has
              // succeeded. Otherwise the same URL is retried on foreground and
              // must not produce a misleading, repeated failure alert.
              failed++;
              done++;
              setQueueProgress({ done, total });
            }
          } catch (err) {
            // Keep transient/unknown failures in the durable App Group queue.
            // Invalid links already return status=none above, so deleting here
            // could lose a valid save when iOS suspends an in-flight request.
            console.warn('[shareQueue] analyzeUrl threw for', url, err);
            break;
          }
        }

        if (batch.length > 0) setSavedBatch(batch);

        // Surface failed URLs
        if (failed > 0) {
          const failMsg = tt('share.failedCount', { count: failed });
          Alert.alert(failMsg);
        }

        // Check remaining queued URLs after this chunk.
        const remaining = await peekShareQueue();
        const remainCount = remaining.length;

        // Keep pending links queued and surface the shared in-app upgrade sheet.
        if (quotaExhausted && remainCount > 0) {
          const [plan, canReward] = await Promise.all([getActivePlan(), canWatchRewardedImport()]);
          setQuotaPlan(plan);
          setRewardEnabled(canReward);
          setQueueRemaining(remainCount);
          setQuotaWaitingCount(remainCount);
          setQuotaSheetVisible(true);
        } else if (remainCount > 0) {
          // More URLs remain (chunk limit reached) — show remaining pill
          setQueueRemaining(remainCount);
        }
      } catch {
        // SharedDefaults not available (Expo Go) — ignore
      } finally {
        setQueueProgress(null);
        processingRef.current = false;
        if (restartQueueRef.current && appActiveRef.current) {
          restartQueueRef.current = false;
          setTimeout(() => processQueueRef.current(), 0);
        }
      }
    };
    processQueueRef.current = processQueue;
    registerContinueCallback(processQueue);
    processQueue();
    const sub = AppState.addEventListener('change', (state) => {
      appActiveRef.current = state === 'active';
      if (state === 'active') {
        restartQueueRef.current = true;
        processQueue();
      }
    });
    return () => {
      sub.remove();
      clearContinueCallback();
    };
  }, []);
  // Post-save map jump: when arriving from the import flow with a focusSpotId,
  // animate the map to that spot's location.
  const searchParams = useLocalSearchParams<{ focusSpotId?: string }>();
  useEffect(() => {
    const fid = searchParams.focusSpotId;
    if (!fid) return;
    const spot = getSpot(fid);
    if (spot) {
      // Clear freeze and jump
      if (unfreezeTimerRef.current) clearTimeout(unfreezeTimerRef.current);
      regionFrozenRef.current = false;
      mapRef.current?.animateToRegion(
        { latitude: spot.latitude, longitude: spot.longitude, latitudeDelta: 0.08, longitudeDelta: 0.08 },
        400,
      );
    }
  }, [searchParams.focusSpotId]);

  const [showLists, setShowLists] = useState(false);
  const [genre, setGenre] = useState<Genre>('all');
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  // Map viewport region for filtering spots in view.
  const [mapRegion, setMapRegion] = useState<Region>(TOKYO_REGION);
  // Area jump sheet visibility.
  const [showAreaSheet, setShowAreaSheet] = useState(false);
  // The spot whose "add to list" sheet is open (null = closed). One shared sheet
  // for all cards, lifted here so a card tap just sets the target id.
  const [listFor, setListFor] = useState<string | null>(null);
  const [userLoc, setUserLoc] = useState<{ latitude: number; longitude: number } | null>(null);
  const mapRef = useRef<MapView>(null);

  // Google-Maps-style split: the map sits at the top and SHRINKS as the sheet
  // grows. Map and sheet never overlap; the map is always visible. We animate
  // the sheet HEIGHT and let the map (flex:1 above it) fill whatever remains.
  const { height: screenH, width: screenW } = useWindowDimensions();
  // 2-column photo grid card width (sheet has px-5 = 20pt each side, 12pt gap).
  const cardW = Math.floor((screenW - 40 - 12) / 2);
  // Three snap points: collapsed (peek, map dominates) / middle / expanded.
  const SHEET_COLLAPSED = Math.round(screenH * 0.2);
  const SHEET_MIDDLE = Math.round(screenH * 0.5);
  const SHEET_EXPANDED = Math.round(screenH * 0.82);
  const sheetH = useSharedValue(SHEET_COLLAPSED);
  const sheetStart = useSharedValue(SHEET_COLLAPSED);

  // Reset sheet to collapsed when screen dimensions change (rotation).
  useEffect(() => {
    sheetH.value = SHEET_COLLAPSED;
    sheetStart.value = SHEET_COLLAPSED;
  }, [screenH]);

  // Map-linked filtering is active only when the MAP itself moves. While the
  // sheet is being dragged (and until its snap settles) region events come
  // from layout resizing, so they are ignored and the grid stays frozen.
  const regionFrozenRef = useRef(false);
  const unfreezeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const freezeRegion = () => {
    if (unfreezeTimerRef.current) clearTimeout(unfreezeTimerRef.current);
    regionFrozenRef.current = true;
  };
  const unfreezeRegionSoon = () => {
    if (unfreezeTimerRef.current) clearTimeout(unfreezeTimerRef.current);
    unfreezeTimerRef.current = setTimeout(() => { regionFrozenRef.current = false; }, 400);
  };

  const sheetPan = Gesture.Pan()
    .onStart(() => {
      sheetStart.value = sheetH.value;
      // Freeze map-linked filtering while the sheet is being dragged — any
      // region event during the drag comes from layout, not the user.
      runOnJS(freezeRegion)();
    })
    .onUpdate((e) => {
      sheetH.value = Math.min(Math.max(sheetStart.value - e.translationY, SHEET_COLLAPSED), SHEET_EXPANDED);
    })
    .onEnd((e) => {
      'worklet';
      // Project where the sheet would settle, then snap to the nearest of the
      // three points. A flick (high velocity) biases the projection up/down.
      const projected = sheetH.value - e.velocityY * 0.12;
      const points = [SHEET_COLLAPSED, SHEET_MIDDLE, SHEET_EXPANDED];
      let target = points[0];
      for (const p of points) {
        if (Math.abs(p - projected) < Math.abs(target - projected)) target = p;
      }
      sheetH.value = withTiming(target, { duration: 320, easing: Easing.out(Easing.cubic) });
      // Unfreeze after the snap animation settles (region events from the
      // resize have fired by then).
      runOnJS(unfreezeRegionSoon)();
    });

  const sheetAnim = useAnimatedStyle(() => ({ height: sheetH.value }));

  // Home shows ONLY the user's saved spots (pins + grid).
  // The full `spots` state remains loaded for trip/list/detail resolution via getSpot.
  const savedSet = useMemo(() => new Set(savedSpotIds), [savedSpotIds]);
  const allSpots = useMemo(() => spots.filter((s) => savedSet.has(s.id)), [spots, savedSet]);

  // Only show genre chips for categories that actually exist in the set.
  const genresPresent = useMemo(() => {
    const set = new Set(allSpots.map((s) => s.category));
    return CATEGORY_ORDER.filter((c) => set.has(c));
  }, [allSpots]);


  // Search and genre filters apply to both pins and cards. Viewport filtering
  // belongs only to the card grid: MapView already clips off-screen markers,
  // and applying a stale viewport a second time can hide a newly-saved pin.
  const filteredSpots = useMemo(() => {
    let list = allSpots;
    if (query.trim()) {
      const q = query.trim().toLowerCase();
      list = list.filter((s) =>
        s.name.toLowerCase().includes(q) ||
        s.area.toLowerCase().includes(q) ||
        s.category.toLowerCase().includes(q) ||
        (s.nameEn?.toLowerCase().includes(q)) ||
        (s.areaEn?.toLowerCase().includes(q)),
      );
    }
    if (genre !== 'all') list = list.filter((s) => s.category === genre);
    return list;
  }, [allSpots, query, genre]);

  const visibleSpots = useMemo(() => {
    // Map viewport filter: include spots within the region + 10% margin.
    const marginLat = mapRegion.latitudeDelta * 0.1;
    const marginLng = mapRegion.longitudeDelta * 0.1;
    const minLat = mapRegion.latitude - mapRegion.latitudeDelta / 2 - marginLat;
    const maxLat = mapRegion.latitude + mapRegion.latitudeDelta / 2 + marginLat;
    const minLng = mapRegion.longitude - mapRegion.longitudeDelta / 2 - marginLng;
    const maxLng = mapRegion.longitude + mapRegion.longitudeDelta / 2 + marginLng;
    return filteredSpots.filter((s) => s.latitude >= minLat && s.latitude <= maxLat && s.longitude >= minLng && s.longitude <= maxLng);
  }, [filteredSpots, mapRegion]);

  // ---- Deterministic pin thinning (map only, grid unaffected) ----
  // DISABLED for now: with few saved spots the thinning is invisible and just
  // hides pins. Re-enable once pin density becomes a real problem (Tokyo with
  // hundreds of saves) by flipping PIN_THINNING_ENABLED.
  const minVisibleZoom = useMemo(() => computeMinVisibleZoom(allSpots), [allSpots]);

  const currentZoom = useMemo(() => {
    const raw = Math.log2(360 / mapRegion.longitudeDelta);
    return Math.max(3, Math.min(16, raw));
  }, [mapRegion.longitudeDelta]);

  // Spots to render as Markers: apply only explicit user filters, then thin by
  // zoom. Viewport filtering is intentionally not repeated here.
  const mapPins = useMemo(() => {
    if (!PIN_THINNING_ENABLED) return filteredSpots;
    return filteredSpots.filter((s) => {
      if (currentZoom >= 15) return true;
      if (isBookmarked(s.id)) return true;
      const minZ = minVisibleZoom.get(s.id) ?? 16;
      return minZ <= currentZoom;
    });
  }, [filteredSpots, currentZoom, minVisibleZoom, isBookmarked]);

  // Whether any filter/search is narrowing the set — distinguishes "you have
  // nothing saved" from "nothing matches these filters" in the empty state.
  const hasFilters = !!query.trim() || genre !== 'all';
  const clearFilters = () => { setQuery(''); setGenre('all'); setSearching(false); };

  const closeSavedBatch = useCallback(() => {
    const batch = savedBatch;
    setSavedBatch(null);
    if (!batch?.length) return;

    // The next screen must reveal what was just saved. Clear explicit filters
    // now, then move the map after the native modal's slide-out has begun.
    setQuery('');
    setGenre('all');
    setSearching(false);
    const target = regionForSpots(batch);
    if (!target) return;
    if (unfreezeTimerRef.current) clearTimeout(unfreezeTimerRef.current);
    regionFrozenRef.current = false;
    setMapRegion(target);
    setTimeout(() => mapRef.current?.animateToRegion(target, 400), 50);
  }, [savedBatch]);

  // Animate map to fit ALL saved spots (for "show all" button).
  const showAllSpots = useCallback(() => {
    if (allSpots.length === 0) return;
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const s of allSpots) {
      if (s.latitude < minLat) minLat = s.latitude;
      if (s.latitude > maxLat) maxLat = s.latitude;
      if (s.longitude < minLng) minLng = s.longitude;
      if (s.longitude > maxLng) maxLng = s.longitude;
    }
    const latDelta = Math.max((maxLat - minLat) * 1.2, 0.02);
    const lngDelta = Math.max((maxLng - minLng) * 1.2, 0.02);
    mapRef.current?.animateToRegion({
      latitude: (minLat + maxLat) / 2,
      longitude: (minLng + maxLng) / 2,
      latitudeDelta: latDelta,
      longitudeDelta: lngDelta,
    }, 400);
  }, [allSpots]);

  // A spot belongs to a list if any list contains it (drives the card icon state).
  const spotInAnyList = (id: string) => lists.some((l) => l.spotIds.includes(id));

  const recenter = () =>
    mapRef.current?.animateToRegion(
      userLoc ? { ...userLoc, latitudeDelta: 0.08, longitudeDelta: 0.08 } : TOKYO_REGION,
      400,
    );

  return (
    <View className="flex-1 bg-base">
      {/* Map area — flex:1 fills whatever the sheet leaves; shrinks as the sheet grows. */}
      <View className="flex-1">
        {MAP_ENGINE === 'maplibre' ? (
          <MapLibreMap spots={mapPins} onPressSpot={(id: string) => router.push(`/spot/${id}`)} />
        ) : (
          <MapView
            ref={mapRef}
            provider={PROVIDER_DEFAULT}
            style={{ flex: 1 }}
            initialRegion={TOKYO_REGION}
            showsUserLocation
            onRegionChangeComplete={(region) => {
              // Only honor region changes when the sheet isn't moving — those
              // are real map moves; sheet-driven layout changes are ignored.
              if (!regionFrozenRef.current) setMapRegion(region);
            }}
            onUserLocationChange={(e) => {
              const c = e.nativeEvent.coordinate;
              if (c) setUserLoc({ latitude: c.latitude, longitude: c.longitude });
            }}
          >
            {mapPins.map((spot) => (
              <SpotMarker key={spot.id} spot={spot} onPress={() => router.push(`/spot/${spot.id}`)} />
            ))}
          </MapView>
        )}
      </View>

      {/* Floating header: bookmark count + avatar (right). */}
      <SafeAreaView edges={['top']} className="absolute left-0 right-0 top-0" pointerEvents="box-none">
        <View className="mt-1 flex-row items-start justify-end px-5">
          <View className="flex-row items-center" style={{ gap: 8 }}>
            <View className="flex-row items-center rounded-full bg-white px-3 py-2" style={{ shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }}>
              <Ionicons name="bookmark" size={14} color={colors.primary} />
              <Text className="ml-1 text-[14px] font-bold text-ink">{savedSpotIds.length}</Text>
            </View>
            <Pressable onPress={() => router.push('/profile')} className="h-10 w-10 items-center justify-center overflow-hidden rounded-full" style={{ backgroundColor: colors.primarySoft, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }}>
              <Ionicons name="person" size={22} color={colors.primary} />
            </Pressable>
          </View>
        </View>
        <View className="mt-2 self-end px-5">
          <Pressable onPress={recenter} className="h-10 w-10 items-center justify-center rounded-full bg-white" style={{ shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 3 } }}>
            <Ionicons name="locate" size={20} color={colors.ink} />
          </Pressable>
        </View>

      </SafeAreaView>

      {/* Bottom sheet — sits BELOW the map (no overlap). Dragging resizes it,
          and the map above shrinks/grows to fill the rest. */}
      <Animated.View
        className="rounded-t-xl3 bg-base px-5"
        style={[
          {
            borderTopLeftRadius: 28,
            borderTopRightRadius: 28,
            shadowColor: '#000',
            shadowOpacity: 0.12,
            shadowRadius: 16,
            shadowOffset: { width: 0, height: -4 },
          },
          sheetAnim,
        ]}
      >
        <GestureDetector gesture={sheetPan}>
          <View className="items-center pb-3 pt-3">
            <View className="h-1.5 w-14 rounded-full" style={{ backgroundColor: colors.subtle }} />
            <Ionicons name="chevron-expand" size={16} color={colors.subtle} style={{ marginTop: 2, opacity: 0.6 }} />
          </View>
        </GestureDetector>

        {/* Search + filters */}
        <View className="mb-3 flex-row items-center" style={{ gap: 8 }}>
          {searching ? (
            <View className="h-10 flex-1 flex-row items-center rounded-full bg-card px-3" style={{ borderWidth: 1, borderColor: colors.hairline }}>
              <Ionicons name="search" size={18} color={colors.subtle} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                autoFocus
                placeholder={t('home.searchPlaceholder')}
                placeholderTextColor={colors.subtle}
                className="ml-2 flex-1 text-[15px] text-ink"
              />
              <Pressable hitSlop={8} onPress={() => { setQuery(''); setSearching(false); }}>
                <Ionicons name="close-circle" size={18} color={colors.subtle} />
              </Pressable>
            </View>
          ) : (
            <>
              <Pressable onPress={() => setSearching(true)} className="h-10 w-10 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
                <Ionicons name="search" size={18} color={colors.subtle} />
              </Pressable>
              {/* 保存 ⇄ リスト toggle */}
              {([false, true] as const).map((isList) => {
                const active = showLists === isList;
                return (
                  <Pressable
                    key={String(isList)}
                    onPress={() => setShowLists(isList)}
                    className="h-10 flex-row items-center justify-center rounded-full px-4"
                    style={{
                      borderWidth: active ? 0 : 1,
                      borderColor: colors.hairline,
                      backgroundColor: active ? colors.primary : colors.card,
                    }}
                  >
                    <Ionicons name={isList ? 'albums-outline' : 'bookmark-outline'} size={15} color={active ? '#FFF' : colors.subtle} style={{ marginRight: 4 }} />
                    <Text className={`text-[14px] font-medium ${active ? 'text-white' : 'text-subtle'}`}>{isList ? t('home.lists') : t('home.savedShort')}</Text>
                  </Pressable>
                );
              })}
            </>
          )}
        </View>

        {!spotsLoaded ? (
          <View className="flex-1 items-center justify-center">
            <ActivityIndicator size="small" color={colors.primary} />
          </View>
        ) : showLists && !query.trim() ? (
          <ListsView />
        ) : (
          <>
            {/* Genre chips with region pill at start */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              className="mb-3"
              style={{ flexGrow: 0 }}
              contentContainerStyle={{ gap: 8, paddingRight: 20 }}
            >
              <Pressable
                onPress={() => setShowAreaSheet(true)}
                className="h-9 flex-row items-center justify-center rounded-full px-4"
                style={{ borderWidth: 1, borderColor: colors.hairline, backgroundColor: colors.card }}
              >
                <Ionicons name="earth-outline" size={14} color={colors.subtle} style={{ marginRight: 4 }} />
                <Text className="text-[14px] font-medium text-subtle">{t('spots.region')}</Text>
              </Pressable>
              <GenreChip label={t('home.allGenre')} active={genre === 'all'} onPress={() => setGenre('all')} />
              {genresPresent.map((c) => (
                <GenreChip key={c} label={t(`home.cat.${c}`)} emoji={emojiFor(c)} active={genre === c} onPress={() => setGenre(c)} />
              ))}
            </ScrollView>

            <ScrollView showsVerticalScrollIndicator={false} className="flex-1" contentContainerStyle={{ paddingBottom: 12, flexGrow: 1 }}>
              {visibleSpots.length === 0 ? (
                <View className="flex-1 items-center justify-center px-8 py-12">
                  <Ionicons
                    name={allSpots.length > 0 ? 'map-outline' : hasFilters ? 'search-outline' : 'bookmark-outline'}
                    size={40}
                    color={colors.subtle}
                  />
                  <Text className="mt-3 text-center text-[17px] font-bold text-ink">
                    {allSpots.length > 0 && !hasFilters ? t('spots.emptyInView') : hasFilters ? t('home.noMatchTitle') : t('home.emptyTitle')}
                  </Text>
                  <Text className="mt-1 text-center text-[14px] text-subtle">
                    {allSpots.length > 0 && !hasFilters ? '' : hasFilters ? t('home.noMatchSub') : t('home.emptySub')}
                  </Text>
                  {allSpots.length > 0 && !hasFilters ? (
                    <Pressable
                      onPress={showAllSpots}
                      accessibilityRole="button"
                      hitSlop={8}
                      className="mt-5 flex-row items-center rounded-full px-5 py-2.5"
                      style={{ backgroundColor: colors.primary }}
                    >
                      <Ionicons name="globe-outline" size={16} color="#FFF" />
                      <Text className="ml-1.5 text-[14px] font-bold text-white">{t('spots.showAll')}</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={hasFilters ? clearFilters : () => router.push('/import-guide')}
                      accessibilityRole="button"
                      hitSlop={8}
                      className="mt-5 flex-row items-center rounded-full px-5 py-2.5"
                      style={{ backgroundColor: colors.primary }}
                    >
                      <Ionicons name={hasFilters ? 'close' : 'add'} size={16} color="#FFF" />
                      <Text className="ml-1.5 text-[14px] font-bold text-white">
                        {hasFilters ? t('home.clearFilters') : t('home.addSpots')}
                      </Text>
                    </Pressable>
                  )}
                </View>
              ) : (
                <View className="flex-row flex-wrap justify-between">
                  {visibleSpots.map((spot) => (
                    <SpotCard
                      key={spot.id}
                      spot={spot}
                      width={cardW}
                      inList={spotInAnyList(spot.id)}
                      onPress={() => router.push(`/spot/${spot.id}`)}
                      onAddToList={() => setListFor(spot.id)}
                    />
                  ))}
                </View>
              )}
            </ScrollView>
          </>
        )}
      </Animated.View>

      <AddToListSheet spotId={listFor} onClose={() => setListFor(null)} />
      <BatchSaveSheet batch={savedBatch} onClose={closeSavedBatch} />
      <ImportLimitSheet
        visible={quotaSheetVisible}
        title={t('share.quotaTitle')}
        body={quotaPlan === 'free'
          ? (rewardEnabled
            ? t('share.quotaBody', { count: quotaWaitingCount })
            : t('import.freeMaxLimitBody'))
          : t('import.premiumLimitBody')}
        dismissLabel={t('share.later')}
        upgradeLabel={t(quotaPlan === 'free' ? 'trip.upgradeCta' : 'import.upgradePlusCta')}
        rewardLabel={t('import.rewardAd')}
        rewardLoadingLabel={t('import.rewardAdLoading')}
        rewardBusy={rewardBusy}
        rewardError={rewardError}
        rewardEnabled={rewardEnabled}
        onDismiss={() => setQuotaSheetVisible(false)}
        onReward={watchAdForQueuedImports}
        onUpgrade={() => {
          setQuotaSheetVisible(false);
          router.push(quotaPlan === 'free' ? '/paywall' : '/paywall?tier=premium_plus');
        }}
      />
      <AreaJumpSheet
        visible={showAreaSheet}
        spots={allSpots}
        onClose={() => setShowAreaSheet(false)}
        onJump={(region) => {
          // Force the grid to follow immediately: clear any freeze and set the
          // region directly instead of waiting for the animation callback.
          if (unfreezeTimerRef.current) clearTimeout(unfreezeTimerRef.current);
          regionFrozenRef.current = false;
          setMapRegion(region);
          mapRef.current?.animateToRegion(region, 400);
          setShowAreaSheet(false);
        }}
      />
      <FAB coachEnabled={!savedBatch && !quotaSheetVisible && !showAreaSheet && listFor === null} />
    </View>
  );
}

function SpotMarker({ spot, onPress }: { spot: Spot; onPress: () => void }) {
  const [loaded, setLoaded] = useState(false);
  return (
    <Marker
      coordinate={{ latitude: spot.latitude, longitude: spot.longitude }}
      onPress={onPress}
      anchor={{ x: 0.5, y: 1 }}
      tracksViewChanges={!loaded}
    >
      <SpotPin category={spot.category} onIconLoad={() => setLoaded(true)} />
    </Marker>
  );
}

function SpotPin({ category, onIconLoad }: { category: Category; onIconLoad?: () => void }) {
  const { color, icon } = pinFor(category);
  useEffect(() => { if (!icon && onIconLoad) onIconLoad(); }, []);
  return (
    <View style={{ alignItems: 'center' }}>
      <View style={{ height: 38, width: 38, borderRadius: 19, backgroundColor: color, alignItems: 'center', justifyContent: 'center', borderWidth: 2, borderColor: '#FFF', shadowColor: '#000', shadowOpacity: 0.25, shadowRadius: 3, shadowOffset: { width: 0, height: 2 } }}>
        {icon ? (
          <Image source={icon} style={{ width: 22, height: 22 }} resizeMode="contain" onLoad={onIconLoad} />
        ) : category === 'Area' ? (
          <View style={{ width: 13, height: 13, borderRadius: 6.5, borderWidth: 2, borderColor: '#FFF' }} />
        ) : (
          <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: '#FFF' }} />
        )}
      </View>
      <View style={{ width: 0, height: 0, marginTop: -3, borderLeftWidth: 5, borderRightWidth: 5, borderTopWidth: 7, borderLeftColor: 'transparent', borderRightColor: 'transparent', borderTopColor: color }} />
    </View>
  );
}


// Flat filter pill: emoji + label. Active = primary bg/white text.
function GenreChip({ label, emoji, active, onPress }: { label: string; emoji?: string; active: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      className="h-9 flex-row items-center justify-center rounded-full px-4"
      style={{
        borderWidth: active ? 0 : 1,
        borderColor: colors.hairline,
        backgroundColor: active ? colors.primary : colors.card,
      }}
    >
      {emoji ? <Text style={{ fontSize: 13, marginRight: 4 }}>{emoji}</Text> : null}
      <Text className={`text-[14px] font-medium ${active ? 'text-white' : 'text-subtle'}`}>{label}</Text>
    </Pressable>
  );
}

function SpotCard({
  spot,
  width,
  inList,
  onPress,
  onAddToList,
}: {
  spot: Spot;
  width: number;
  inList: boolean;
  onPress: () => void;
  onAddToList: () => void;
}) {
  const { i18n } = useTranslation();
  return (
    <Pressable
      onPress={onPress}
      className="overflow-hidden bg-card"
      style={{ width, marginBottom: 12, borderRadius: 20, borderWidth: 1, borderColor: colors.hairline }}
    >
      <View style={{ height: Math.round(width * 0.78), backgroundColor: colors.primarySoft }}>
        <AuthenticatedImage
          uri={spot.photoUrl}
          style={{ width: '100%', height: '100%' }}
          fallback={(
            <View className="flex-1 items-center justify-center">
              <Text style={{ fontSize: 44 }}>{spot.emoji}</Text>
            </View>
          )}
        />
        <Pressable
          onPress={onAddToList}
          hitSlop={8}
          className="absolute h-8 w-8 items-center justify-center rounded-full"
          style={{ top: 8, right: 8, backgroundColor: 'rgba(255,255,255,0.92)' }}
        >
          <Ionicons name={inList ? 'albums' : 'albums-outline'} size={16} color={inList ? colors.primary : colors.subtle} />
        </Pressable>
      </View>
      <View className="px-3 pb-3 pt-2">
        <Text className="text-[12px] text-subtle" style={{ letterSpacing: 1 }}>
          {CATEGORY_EN[spot.category] ?? spot.category.toLowerCase()}
        </Text>
        <Text
          className="mt-0.5 text-[17px] text-ink"
          numberOfLines={1}
          style={{ fontFamily: fonts.serif, fontWeight: '400' }}
        >
          {spotDisplayName(spot, i18n.language)}
        </Text>
      </View>
    </Pressable>
  );
}

// Bottom sheet: pick which list(s) a spot belongs to. Tapping a list toggles
// membership; "＋リスト作成" reveals an inline name field that creates a list and
// drops the spot straight into it (Google-Maps "save to list" model).
function AddToListSheet({ spotId, onClose }: { spotId: string | null; onClose: () => void }) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { lists, getSpot, addSpotToList, removeSpotFromList, createList } = useApp();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState(LIST_EMOJIS[0]);

  const reset = () => {
    setCreating(false);
    setName('');
    setEmoji(LIST_EMOJIS[0]);
  };

  // Copied from ListsView so the sheet rows match the リスト tab exactly.
  const renderListPreview = (spots: Spot[], fallbackEmoji: string) => {
    const preview = spots.slice(0, 3);
    return (
      <View style={{ width: 128, height: 58 }}>
        {preview.length ? (
          preview.map((spot, i) => (
            <View
              key={spot.id}
              style={{
                position: 'absolute',
                left: i * 34,
                top: i === 1 ? 3 : 0,
                zIndex: 3 - i,
                borderRadius: 15,
                borderWidth: 2,
                borderColor: colors.white,
                shadowColor: '#000',
                shadowOpacity: 0.08,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 3 },
              }}
            >
              <SpotThumb emoji={spot.emoji} category={spot.category} size={54} radius={13} photoUrl={spot.photoUrl} />
            </View>
          ))
        ) : (
          <View
            className="items-center justify-center"
            style={{ width: 54, height: 54, borderRadius: 13, backgroundColor: colors.primarySoft }}
          >
            <Text className="text-[24px]">{fallbackEmoji}</Text>
          </View>
        )}
      </View>
    );
  };

  const submitCreate = () => {
    const trimmed = name.trim();
    if (!trimmed || !spotId) return;
    const id = createList(trimmed, emoji);
    addSpotToList(id, spotId);
    reset();
  };

  return (
    <Modal visible={spotId !== null} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        className="flex-1 justify-end"
        style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
        onPress={() => {
          reset();
          onClose();
        }}
      >
        <Pressable
          className="bg-base px-5 pt-3"
          style={{ borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: insets.bottom + 16, height: Math.round(height * 0.6) }}
          onPress={() => {}}
        >
          <View className="mb-3 h-1 w-10 self-center rounded-full" style={{ backgroundColor: colors.hairline }} />
          <View className="mb-3 flex-row items-center justify-between">
            <Text className="text-[18px] font-bold text-ink">{t('lists.addToList')}</Text>
            <Pressable
              hitSlop={8}
              onPress={() => {
                reset();
                onClose();
              }}
            >
              <Ionicons name="close" size={22} color={colors.subtle} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} className="flex-1">
            {/* New list first (matches the リスト tab order), then existing lists below. */}
            {creating ? (
              <View className="mb-3">
                {/* Name + emoji picker — same controls as the /list/new screen. */}
                <View className="rounded-xl2 bg-card px-4" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
                  <TextInput
                    value={name}
                    onChangeText={setName}
                    autoFocus
                    placeholder={t('lists.namePlaceholder')}
                    placeholderTextColor={colors.subtle}
                    onSubmitEditing={submitCreate}
                    returnKeyType="done"
                    className="h-[52px] text-[16px] text-ink"
                  />
                </View>

                <View className="mt-4 flex-row flex-wrap" style={{ gap: 10 }}>
                  {LIST_EMOJIS.map((e) => {
                    const active = e === emoji;
                    return (
                      <Pressable
                        key={e}
                        onPress={() => setEmoji(e)}
                        className="h-12 w-12 items-center justify-center rounded-full bg-card"
                        style={{ borderWidth: active ? 2 : 1, borderColor: active ? colors.primary : colors.hairline }}
                      >
                        <Text className="text-[22px]">{e}</Text>
                      </Pressable>
                    );
                  })}
                </View>

                <Pressable
                  disabled={!name.trim()}
                  onPress={submitCreate}
                  className="mt-4 h-[54px] items-center justify-center rounded-xl2"
                  style={{ borderRadius: 20, backgroundColor: name.trim() ? colors.primary : colors.hairline }}
                >
                  <Text className={`text-[17px] font-bold ${name.trim() ? 'text-white' : 'text-subtle'}`}>{t('lists.create')}</Text>
                </Pressable>
              </View>
            ) : (
              <Pressable
                onPress={() => setCreating(true)}
                className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
                style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
              >
                <View className="h-12 w-12 items-center justify-center rounded-xl2" style={{ borderRadius: 12, backgroundColor: colors.primary }}>
                  <Ionicons name="add" size={24} color="#FFF" />
                </View>
                <Text className="ml-3 text-[16px] font-bold text-ink">{t('lists.newList')}</Text>
              </Pressable>
            )}

            {lists.map((list) => {
              const member = spotId ? list.spotIds.includes(spotId) : false;
              const previewSpots = list.spotIds.map((id) => getSpot(id)).filter((s): s is Spot => !!s);
              return (
                <Pressable
                  key={list.id}
                  onPress={() => {
                    if (!spotId) return;
                    if (member) removeSpotFromList(list.id, spotId);
                    else addSpotToList(list.id, spotId);
                  }}
                  className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
                  style={{
                    minHeight: 84,
                    borderRadius: 18,
                    borderWidth: 1,
                    borderColor: colors.hairline,
                    shadowColor: '#000',
                    shadowOpacity: 0.035,
                    shadowRadius: 10,
                    shadowOffset: { width: 0, height: 4 },
                  }}
                >
                  {renderListPreview(previewSpots, list.emoji)}
                  <View className="ml-2 flex-1">
                    <Text className="text-[16px] font-semibold text-ink">{list.name}</Text>
                    <Text className="mt-0.5 text-[13px] text-subtle">{t('lists.spotsCount', { count: list.spotIds.length })}</Text>
                  </View>
                  <Ionicons
                    name={member ? 'checkmark-circle' : 'ellipse-outline'}
                    size={24}
                    color={member ? colors.primary : colors.subtle}
                  />
                </Pressable>
              );
            })}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// Bottom sheet shown after batch save from Share Extension. Shows saved spots
// and lets the user add them all to an existing or new list.
function BatchSaveSheet({ batch, onClose }: { batch: Candidate[] | null; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const { lists, getSpot, addSpotToList, createList } = useApp();
  const { showToast } = useShareProgress();

  type SheetView = 'summary' | 'pickList' | 'createList';
  const [view, setView] = useState<SheetView>('summary');
  const [selectedListId, setSelectedListId] = useState<string | null>(null);
  const [newName, setNewName] = useState('');
  const [newEmoji, setNewEmoji] = useState(LIST_EMOJIS[0]);

  const reset = () => {
    setView('summary');
    setSelectedListId(null);
    setNewName('');
    setNewEmoji(LIST_EMOJIS[0]);
  };

  const dismiss = () => {
    reset();
    onClose();
  };

  const addAllToList = (listId: string, listName?: string) => {
    if (!batch) return;
    for (const spot of batch) {
      addSpotToList(listId, spot.id);
    }
    // Show confirmation toast
    const displayName = listName ?? lists.find((l) => l.id === listId)?.name ?? '';
    showToast(t('lists.addedToList', { count: batch.length, name: displayName }));
    dismiss();
  };

  const handleCreateAndAdd = () => {
    const trimmed = newName.trim();
    if (!trimmed || !batch) return;
    const id = createList(trimmed, newEmoji);
    addAllToList(id, trimmed);
  };

  const goBack = () => setView('summary');

  return (
    <Modal visible={batch !== null} transparent animationType="slide" onRequestClose={dismiss}>
      <Pressable
        className="flex-1 justify-end"
        style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
        onPress={dismiss}
      >
        <Pressable
          className="bg-base px-5 pt-3"
          style={{ borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: insets.bottom + 16, height: Math.round(height * 0.6) }}
          onPress={() => {}}
        >
          <View className="mb-3 h-1 w-10 self-center rounded-full" style={{ backgroundColor: colors.hairline }} />

          {view === 'summary' && (
            <>
              {/* Title */}
              <Text className="mb-2 text-[18px] font-bold text-ink">
                {t('share.batchTitle', { count: batch?.length ?? 0 })}
              </Text>

              {/* Action row */}
              <View className="mb-3 flex-row" style={{ gap: 8 }}>
                <Pressable
                  onPress={() => setView('pickList')}
                  accessibilityRole="button"
                  className="h-9 flex-row items-center rounded-full px-3"
                  style={{ backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.hairline }}
                >
                  <Ionicons name="albums-outline" size={15} color={colors.primary} style={{ marginRight: 4 }} />
                  <Text className="text-[14px] font-medium" style={{ color: colors.primary }}>{t('share.chooseList')}</Text>
                </Pressable>
                <Pressable
                  onPress={() => setView('createList')}
                  accessibilityRole="button"
                  className="h-9 flex-row items-center rounded-full px-3"
                  style={{ backgroundColor: colors.primarySoft, borderWidth: 1, borderColor: colors.hairline }}
                >
                  <Ionicons name="add" size={15} color={colors.primary} style={{ marginRight: 4 }} />
                  <Text className="text-[14px] font-medium" style={{ color: colors.primary }}>{t('share.createNew')}</Text>
                </Pressable>
                <Pressable
                  onPress={dismiss}
                  accessibilityRole="button"
                  className="h-9 flex-row items-center rounded-full px-3"
                  style={{ borderWidth: 1, borderColor: colors.hairline }}
                >
                  <Text className="text-[14px] font-medium text-subtle">{t('share.later')}</Text>
                </Pressable>
              </View>

              {/* Spot list */}
              <ScrollView showsVerticalScrollIndicator={false} className="flex-1">
                {batch?.map((spot) => (
                  <View key={spot.id} className="mb-2 flex-row items-center rounded-xl2 bg-card p-2" style={{ borderRadius: 14, borderWidth: 1, borderColor: colors.hairline }}>
                    <SpotThumb emoji={spot.emoji} category={spot.category} size={44} radius={10} photoUrl={spot.photoUrl} />
                    <Text className="ml-3 flex-1 text-[15px] font-medium text-ink" numberOfLines={1}>
                      {spotDisplayName(spot, i18n.language)}
                    </Text>
                  </View>
                ))}
              </ScrollView>
            </>
          )}

          {view === 'pickList' && (
            <>
              {/* Header with back */}
              <View className="mb-3 flex-row items-center">
                <Pressable hitSlop={8} onPress={goBack} accessibilityRole="button">
                  <Ionicons name="chevron-back" size={22} color={colors.ink} />
                </Pressable>
                <Text className="ml-2 text-[18px] font-bold text-ink">{t('share.chooseList')}</Text>
              </View>

              <ScrollView showsVerticalScrollIndicator={false} className="flex-1">
                {lists.map((list) => {
                  const selected = selectedListId === list.id;
                  const previewSpots = list.spotIds.map((id) => getSpot(id)).filter((s): s is Spot => !!s);
                  return (
                    <Pressable
                      key={list.id}
                      onPress={() => setSelectedListId(selected ? null : list.id)}
                      accessibilityRole="button"
                      className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
                      style={{
                        minHeight: 84,
                        borderRadius: 18,
                        borderWidth: selected ? 2 : 1,
                        borderColor: selected ? colors.primary : colors.hairline,
                        shadowColor: '#000',
                        shadowOpacity: 0.035,
                        shadowRadius: 10,
                        shadowOffset: { width: 0, height: 4 },
                      }}
                    >
                      <Text className="text-[22px]">{list.emoji}</Text>
                      <View className="ml-3 flex-1">
                        <Text className="text-[16px] font-semibold text-ink">{list.name}</Text>
                        <Text className="mt-0.5 text-[13px] text-subtle">{t('lists.spotsCount', { count: list.spotIds.length })}</Text>
                      </View>
                      <Ionicons
                        name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                        size={24}
                        color={selected ? colors.primary : colors.subtle}
                      />
                    </Pressable>
                  );
                })}
              </ScrollView>

              {/* Save button */}
              <Pressable
                disabled={!selectedListId}
                onPress={() => selectedListId && addAllToList(selectedListId)}
                accessibilityRole="button"
                className="mt-2 h-[54px] items-center justify-center rounded-xl2"
                style={{ borderRadius: 20, backgroundColor: selectedListId ? colors.primary : colors.hairline }}
              >
                <Text className={`text-[17px] font-bold ${selectedListId ? 'text-white' : 'text-subtle'}`}>{t('share.save')}</Text>
              </Pressable>
            </>
          )}

          {view === 'createList' && (
            <>
              {/* Header with back */}
              <View className="mb-3 flex-row items-center">
                <Pressable hitSlop={8} onPress={goBack} accessibilityRole="button">
                  <Ionicons name="chevron-back" size={22} color={colors.ink} />
                </Pressable>
                <Text className="ml-2 text-[18px] font-bold text-ink">{t('share.createNew')}</Text>
              </View>

              {/* Name input */}
              <View className="rounded-xl2 bg-card px-4" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
                <TextInput
                  value={newName}
                  onChangeText={setNewName}
                  autoFocus
                  placeholder={t('lists.namePlaceholder')}
                  placeholderTextColor={colors.subtle}
                  onSubmitEditing={handleCreateAndAdd}
                  returnKeyType="done"
                  className="h-[52px] text-[16px] text-ink"
                />
              </View>

              {/* Emoji picker */}
              <View className="mt-4 flex-row flex-wrap" style={{ gap: 10 }}>
                {LIST_EMOJIS.map((e) => {
                  const active = e === newEmoji;
                  return (
                    <Pressable
                      key={e}
                      onPress={() => setNewEmoji(e)}
                      accessibilityRole="button"
                      className="h-12 w-12 items-center justify-center rounded-full bg-card"
                      style={{ borderWidth: active ? 2 : 1, borderColor: active ? colors.primary : colors.hairline }}
                    >
                      <Text className="text-[22px]">{e}</Text>
                    </Pressable>
                  );
                })}
              </View>

              {/* Create + add button */}
              <Pressable
                disabled={!newName.trim()}
                onPress={handleCreateAndAdd}
                accessibilityRole="button"
                className="mt-4 h-[54px] items-center justify-center rounded-xl2"
                style={{ borderRadius: 20, backgroundColor: newName.trim() ? colors.primary : colors.hairline }}
              >
                <Text className={`text-[17px] font-bold ${newName.trim() ? 'text-white' : 'text-subtle'}`}>{t('share.save')}</Text>
              </Pressable>
            </>
          )}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

// Extract country from an address string. Handles both formats:
//  - Japanese: "日本、〒110-8711 東京都台東区上野公園９−８３" (country FIRST, 、separator)
//  - English:  "1-14-1 Tamagawa, Setagaya City, Tokyo 158-0094, Japan" (country LAST)
// Returns a normalized key ("Japan" for both 日本/Japan) so groups merge.
function countryFromAddress(address?: string): string {
  if (!address) return '';
  const parts = address.split(/[、,]/).map((p) => p.trim()).filter(Boolean);
  for (const seg of parts) {
    if (/^(日本|japan)$/i.test(seg)) return 'Japan';
  }
  // English-style: country is the last segment that isn't mostly digits.
  for (let i = parts.length - 1; i >= 0; i--) {
    const seg = parts[i].replace(/〒\s*\d{3}[-‐]?\d{4}/g, '').trim();
    if (!seg) continue;
    const digits = seg.replace(/[^\d０-９]/g, '').length;
    if (digits > seg.length * 0.4) continue;
    return seg;
  }
  return '';
}

// Japanese display names for countries that appear in saved addresses.
// (Intl.DisplayNames needs ISO codes, which we don't have — small map instead.)
const COUNTRY_JA: Record<string, string> = {
  Japan: '日本',
  Thailand: 'タイ',
  Turkey: 'トルコ',
  Türkiye: 'トルコ',
  'South Korea': '韓国',
  Taiwan: '台湾',
  China: '中国',
  'United States': 'アメリカ',
  France: 'フランス',
  Italy: 'イタリア',
  Spain: 'スペイン',
  Vietnam: 'ベトナム',
  Indonesia: 'インドネシア',
  Singapore: 'シンガポール',
};

// 47 prefectures: [kanji, romaji]. Used to merge mixed-language addresses
// ("東京都" and "Tokyo" are the same group) and to localize the label.
const PREFS: [string, string][] = [
  ['北海道', 'Hokkaido'], ['青森県', 'Aomori'], ['岩手県', 'Iwate'], ['宮城県', 'Miyagi'],
  ['秋田県', 'Akita'], ['山形県', 'Yamagata'], ['福島県', 'Fukushima'], ['茨城県', 'Ibaraki'],
  ['栃木県', 'Tochigi'], ['群馬県', 'Gunma'], ['埼玉県', 'Saitama'], ['千葉県', 'Chiba'],
  ['東京都', 'Tokyo'], ['神奈川県', 'Kanagawa'], ['新潟県', 'Niigata'], ['富山県', 'Toyama'],
  ['石川県', 'Ishikawa'], ['福井県', 'Fukui'], ['山梨県', 'Yamanashi'], ['長野県', 'Nagano'],
  ['岐阜県', 'Gifu'], ['静岡県', 'Shizuoka'], ['愛知県', 'Aichi'], ['三重県', 'Mie'],
  ['滋賀県', 'Shiga'], ['京都府', 'Kyoto'], ['大阪府', 'Osaka'], ['兵庫県', 'Hyogo'],
  ['奈良県', 'Nara'], ['和歌山県', 'Wakayama'], ['鳥取県', 'Tottori'], ['島根県', 'Shimane'],
  ['岡山県', 'Okayama'], ['広島県', 'Hiroshima'], ['山口県', 'Yamaguchi'], ['徳島県', 'Tokushima'],
  ['香川県', 'Kagawa'], ['愛媛県', 'Ehime'], ['高知県', 'Kochi'], ['福岡県', 'Fukuoka'],
  ['佐賀県', 'Saga'], ['長崎県', 'Nagasaki'], ['熊本県', 'Kumamoto'], ['大分県', 'Oita'],
  ['宮崎県', 'Miyazaki'], ['鹿児島県', 'Kagoshima'], ['沖縄県', 'Okinawa'],
];

// Canonicalize a prefecture/state label: match against the PREFS table in
// either language and return the label for the current UI language.
function canonPref(seg: string, lang: string): string {
  // Strip only explicit suffixes ("Tokyo Prefecture", "Kagoshima-ken") — a
  // bare trailing "to/fu/ken" must NOT be eaten (Kumamoto, Gifu, ...).
  const norm = seg.replace(/\s+(prefecture|pref\.?)$/i, '').replace(/-(ken|fu|to)$/i, '').trim().toLowerCase();
  for (const [kanji, romaji] of PREFS) {
    if (seg === kanji || norm === romaji.toLowerCase()) {
      return lang === 'ja' ? kanji : romaji;
    }
  }
  return seg;
}

// Extract the prefecture (JP) / state・province (overseas) from an address.
function regionFromAddress(address: string, country: string, lang: string): string {
  // JA-format: kanji prefecture token (東京都 / 京都府 / 千葉県 / 北海道).
  const m = address.match(/[一-龠ぁ-ヶ]{2,4}[都道府県]/);
  if (m) return canonPref(m[0], lang);
  // EN-format: segment right before the country, postal/digits stripped.
  const parts = address.split(/[、,]/).map((p) => p.trim()).filter(Boolean);
  let idx = -1;
  for (let i = parts.length - 1; i >= 0; i--) {
    if (/^(日本|japan)$/i.test(parts[i]) || parts[i] === country) { idx = i; break; }
  }
  const raw = (idx > 0 ? parts[idx - 1] : parts.length > 1 ? parts[parts.length - 2] : '') ?? '';
  const seg = raw
    .replace(/〒?\s*\d{3}[-‐]?\d{4}/g, '')
    .replace(/\b\d+\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return seg ? canonPref(seg, lang) : '';
}

// Area jump sheet: two-level country → area list derived from saved spots.
function AreaJumpSheet({
  visible,
  spots,
  onClose,
  onJump,
}: {
  visible: boolean;
  spots: Spot[];
  onClose: () => void;
  onJump: (region: Region) => void;
}) {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();

  // Build grouped data: country → prefecture/state with counts and spot refs.
  const grouped = useMemo(() => {
    const countryMap = new Map<string, Map<string, Spot[]>>();
    for (const s of spots) {
      const country = countryFromAddress(s.address) || t('spots.region');
      const area = regionFromAddress(s.address ?? '', country, i18n.language) || t('spots.otherArea');
      if (!countryMap.has(country)) countryMap.set(country, new Map());
      const areaMap = countryMap.get(country)!;
      if (!areaMap.has(area)) areaMap.set(area, []);
      areaMap.get(area)!.push(s);
    }
    // Sort countries by total spot count desc.
    const result: { country: string; countryDisplay: string; count: number; areas: { area: string; spots: Spot[] }[] }[] = [];
    for (const [country, areaMap] of countryMap) {
      const countryDisplay = i18n.language === 'ja' ? (COUNTRY_JA[country] ?? country) : country;
      const areas = [...areaMap.entries()]
        .map(([area, areaSpots]) => ({ area, spots: areaSpots }))
        .sort((a, b) => b.spots.length - a.spots.length);
      const count = areas.reduce((sum, a) => sum + a.spots.length, 0);
      result.push({ country, countryDisplay, count, areas });
    }
    result.sort((a, b) => b.count - a.count);
    return result;
  }, [spots, i18n.language, t]);

  const jumpToSpots = (spotsToFit: Spot[]) => {
    if (spotsToFit.length === 0) return;
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const s of spotsToFit) {
      if (s.latitude < minLat) minLat = s.latitude;
      if (s.latitude > maxLat) maxLat = s.latitude;
      if (s.longitude < minLng) minLng = s.longitude;
      if (s.longitude > maxLng) maxLng = s.longitude;
    }
    const latDelta = Math.max((maxLat - minLat) * 1.4, 0.02);
    const lngDelta = Math.max((maxLng - minLng) * 1.4, 0.02);
    onJump({
      latitude: (minLat + maxLat) / 2,
      longitude: (minLng + maxLng) / 2,
      latitudeDelta: latDelta,
      longitudeDelta: lngDelta,
    });
  };

  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable
        className="flex-1 justify-end"
        style={{ backgroundColor: 'rgba(0,0,0,0.5)' }}
        onPress={onClose}
      >
        <Pressable
          className="bg-base px-5 pt-3"
          style={{ borderTopLeftRadius: 28, borderTopRightRadius: 28, paddingBottom: insets.bottom + 16, height: Math.round(height * 0.6) }}
          onPress={() => {}}
        >
          <View className="mb-3 h-1 w-10 self-center rounded-full" style={{ backgroundColor: colors.hairline }} />
          <View className="mb-3 flex-row items-center justify-between">
            <Text className="text-[18px] font-bold text-ink">{t('spots.region')}</Text>
            <Pressable hitSlop={8} onPress={onClose}>
              <Ionicons name="close" size={22} color={colors.subtle} />
            </Pressable>
          </View>

          <ScrollView showsVerticalScrollIndicator={false} className="flex-1">
            {grouped.map((group) => (
              <View key={group.country} className="mb-4">
                {/* Country header — tappable */}
                <Pressable
                  onPress={() => {
                    const allInCountry = group.areas.flatMap((a) => a.spots);
                    jumpToSpots(allInCountry);
                  }}
                  className="mb-2 flex-row items-center justify-between"
                >
                  <Text className="text-[16px] font-bold text-ink">{group.countryDisplay}</Text>
                  <View className="rounded-full px-2 py-0.5" style={{ backgroundColor: colors.primarySoft }}>
                    <Text className="text-[12px] font-medium" style={{ color: colors.primary }}>{group.count}</Text>
                  </View>
                </Pressable>
                {/* Area rows */}
                {group.areas.map((areaItem) => (
                  <Pressable
                    key={areaItem.area}
                    onPress={() => jumpToSpots(areaItem.spots)}
                    className="flex-row items-center justify-between rounded-xl py-2.5 px-3 mb-1"
                    style={{ backgroundColor: colors.card, borderRadius: 12, borderWidth: 1, borderColor: colors.hairline }}
                  >
                    <Text className="flex-1 text-[15px] text-ink" numberOfLines={1}>{areaItem.area}</Text>
                    <Text className="ml-2 text-[13px] text-subtle">{areaItem.spots.length}</Text>
                  </Pressable>
                ))}
              </View>
            ))}
          </ScrollView>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

function ListsView() {
  const router = useRouter();
  const { t } = useTranslation();
  const { lists, getSpot } = useApp();

  const renderListPreview = (spots: Spot[], fallbackEmoji: string) => {
    const preview = spots.slice(0, 3);
    return (
      <View style={{ width: 128, height: 58 }}>
        {preview.length ? (
          preview.map((spot, i) => (
            <View
              key={spot.id}
              style={{
                position: 'absolute',
                left: i * 34,
                top: i === 1 ? 3 : 0,
                zIndex: 3 - i,
                borderRadius: 15,
                borderWidth: 2,
                borderColor: colors.white,
                shadowColor: '#000',
                shadowOpacity: 0.08,
                shadowRadius: 8,
                shadowOffset: { width: 0, height: 3 },
              }}
            >
              <SpotThumb emoji={spot.emoji} category={spot.category} size={54} radius={13} photoUrl={spot.photoUrl} />
            </View>
          ))
        ) : (
          <View
            className="items-center justify-center"
            style={{ width: 54, height: 54, borderRadius: 13, backgroundColor: colors.primarySoft }}
          >
            <Text className="text-[24px]">{fallbackEmoji}</Text>
          </View>
        )}
      </View>
    );
  };

  return (
    <ScrollView showsVerticalScrollIndicator={false} className="flex-1" contentContainerStyle={{ paddingBottom: 8 }}>
      <Pressable
        onPress={() => router.push('/list/new')}
        className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
        style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
      >
        <View className="h-12 w-12 items-center justify-center rounded-xl2" style={{ borderRadius: 12, backgroundColor: colors.primary }}>
          <Ionicons name="add" size={24} color="#FFF" />
        </View>
        <Text className="ml-3 text-[16px] font-bold text-ink">{t('lists.newList')}</Text>
      </Pressable>
      {lists.map((list) => {
        const previewSpots = list.spotIds.map((id) => getSpot(id)).filter((s): s is Spot => !!s);
        return (
          <Pressable
            key={list.id}
            onPress={() => router.push(`/list/${list.id}`)}
            className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
            style={{
              minHeight: 84,
              borderRadius: 18,
              borderWidth: 1,
              borderColor: colors.hairline,
              shadowColor: '#000',
              shadowOpacity: 0.035,
              shadowRadius: 10,
              shadowOffset: { width: 0, height: 4 },
            }}
          >
            {renderListPreview(previewSpots, list.emoji)}
            <View className="ml-2 flex-1">
              <Text className="text-[16px] font-semibold text-ink">{list.name}</Text>
              <Text className="mt-0.5 text-[13px] text-subtle">{t('lists.spotsCount', { count: list.spotIds.length })}</Text>
            </View>
            <Ionicons name="chevron-forward" size={18} color={colors.subtle} />
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
