// Tier-based trip planning engine — lodging-first multi-region design.
//
// NEW (multi-region):
//   Before clustering spots into days, the engine groups spots into REGIONS
//   via single-linkage clustering (threshold: 180min travel to nearest member).
//   Each region is allocated days proportionally, gets its own lodging anchor
//   (from lodgingSpotIds), and is planned independently.  Inter-region
//   transitions are assumed to be flights / long-haul (metadata only).
//
// Priority order:
//   Tier 0 — Must-visit (tickets/reservations) + Full-day spots (theme parks)
//   Tier 1 — Lodging anchor: per-region from lodgingSpotIds (or single
//            lodgingSpotId for backwards compat). Each day's route is
//            optimised as a round-trip from/to the anchor.
//   Tier 2 — Closed days + Opening hours (auto from DB)
//   → Algorithmic clustering + NN + 2-opt local search
//
// After tiers place/filter spots, remaining are filled via clustering + NN,
// then optimised with local search (relocate, swap).

import type { Spot } from '../data/spots';
import type { TripConstraints, MustVisit, DropReason } from '../data/trips';
import { dateToDow, dateToDowOffset } from './date';
import { haversineKm, estimateLeg, nearestNeighbourOrder } from './geo';
import type { TravelMode } from './geo';

// ── Types ────────────────────────────────────────────────────────────────────

export type EngineDayPlan = {
  spotIds: string[];
  totalMinutes: number; // dwell + travel
};

export type CandidateInfo = { id: string; reason: DropReason };

/** Assumptions the engine made, surfaced for the (future) chips UI. */
export type EngineAssumptions = {
  /** True when the trip spans multiple regions (inter-region travel is flight). */
  interRegionFlight: boolean;
  /** Per-region metadata. */
  regions: {
    spotIds: string[];
    days: number;
    transport: 'walk+transit' | 'car';
    /** The lodging anchor selected for this region (if any). */
    lodgingSpotId?: string;
  }[];
};

export type EngineResult = {
  days: EngineDayPlan[];
  candidates: string[]; // spot IDs that didn't fit (backwards compat)
  candidateReasons: CandidateInfo[]; // same IDs with reason
  suggestion?: string;
  usedLlm: boolean;
  /** Engine assumptions for the future chips UI. */
  assumptions: EngineAssumptions;
  /** Per-day lodging anchor (aligned with days[]). null = no lodging that day. */
  dayLodging: (string | null)[];
};

// ── Constants ────────────────────────────────────────────────────────────────

// A normal sightseeing day is roughly 09:00–19:00. The previous 8-hour cap
// was overly conservative and pushed otherwise feasible urban stops into the
// candidate list before opening-hours checks even ran.
export const DAY_BUDGET = 600; // 10 hours
const DWELL_FALLBACK = 30;
// Travel/quality scoring: express detour minutes in rating-equivalent points so
// a spot's route cost trades off against its rating during over-budget drops.
const DETOUR_RATING_DIVISOR = 30; // ~30min of detour ≈ 1.0 rating point
// Missing ratings mean "not enough data", not "bad place". Use a neutral
// baseline so unrated saved spots are not the first ones discarded.
const UNRATED_PRIORITY = 4.0;
// Four or more same-category stops in one day is difficult to scan and was a
// recurring fuzz-test failure after late rescue/rebalance passes.
const MAX_SAME_CATEGORY_PER_DAY = 3;

/** Region grouping threshold: spots within 180min travel join the same region. */
const REGION_TRAVEL_THRESHOLD = 180; // minutes

// Major-city centroids for urban vs. car transport inference (30km radius).
const JP_MAJOR_CITIES: { lat: number; lng: number }[] = [
  { lat: 35.6762, lng: 139.6503 }, // Tokyo
  { lat: 34.6937, lng: 135.5023 }, // Osaka
  { lat: 35.1815, lng: 136.9066 }, // Nagoya
  { lat: 33.5904, lng: 130.4017 }, // Fukuoka
  { lat: 43.0618, lng: 141.3545 }, // Sapporo
  { lat: 35.0116, lng: 135.7681 }, // Kyoto
  { lat: 35.4437, lng: 139.6380 }, // Yokohama
  { lat: 34.6901, lng: 135.1956 }, // Kobe
];

// ── Helpers ──────────────────────────────────────────────────────────────────

function spotDwell(s: Spot): number {
  // Null-dwell non-Lodging categories use a compact generic visit rather than
  // consuming almost an hour without category evidence.
  // so they can be scheduled. Lodging null-dwell uses the standard fallback.
  if (s.dwell != null) return s.dwell;
  return s.category === 'Lodging' ? DWELL_FALLBACK : 30;
}

function travelMin(a: Spot, b: Spot): number {
  return estimateLeg(a, b).minutes;
}

function dayMinutes(spots: Spot[], anchor?: Spot): number {
  let total = 0;
  for (let i = 0; i < spots.length; i++) {
    total += spotDwell(spots[i]);
    if (i > 0) total += travelMin(spots[i - 1], spots[i]);
  }
  // Add travel from/to lodging anchor if set
  if (anchor && spots.length > 0) {
    total += travelMin(anchor, spots[0]); // hotel → first spot
    total += travelMin(spots[spots.length - 1], anchor); // last spot → hotel
  }
  return total;
}

// Extra travel a spot adds to an ordered day: the detour cost of keeping it in
// the route (leg-in + leg-out minus the direct leg its neighbours would share
// if it were removed). Endpoints fall back to the anchor when one is set.
function marginalTravel(spots: Spot[], i: number, anchor?: Spot): number {
  const cur = spots[i];
  const prev = i > 0 ? spots[i - 1] : anchor;
  const next = i < spots.length - 1 ? spots[i + 1] : anchor;
  const withCur =
    (prev ? travelMin(prev, cur) : 0) + (next ? travelMin(cur, next) : 0);
  const withoutCur = prev && next ? travelMin(prev, next) : 0;
  return withCur - withoutCur;
}

function priorityRating(s: Spot): number {
  return s.rating > 0 ? s.rating : UNRATED_PRIORITY;
}

function isFullDay(s: Spot): boolean {
  // A spot whose dwell is >= 4h occupies effectively the whole day regardless of
  // category (theme parks / water parks are Play, but golf courses and ski
  // resorts carry 240–360min dwell under Other/Play too). Treat any such spot as
  // a full-day anchor so it isn't crammed alongside others and blown over budget.
  return spotDwell(s) >= 240;
}

// Check if a spot is closed on a given day-of-week (0=Mon..6=Sun)
function isClosedOn(s: Spot, dayOfWeek: number): boolean {
  if (!s.openingHours) return false;
  const entry = s.openingHours.find((h) => h.day === dayOfWeek);
  return entry?.closed === true;
}



// Centroid of a set of spots
function centroid(spots: Spot[]): { lat: number; lng: number } {
  const n = spots.length;
  if (n === 0) return { lat: 0, lng: 0 };
  let lat = 0;
  let lng = 0;
  for (const s of spots) {
    lat += s.latitude;
    lng += s.longitude;
  }
  return { lat: lat / n, lng: lng / n };
}

// Distance from spot to a centroid
function distToCentroid(s: Spot, c: { lat: number; lng: number }): number {
  return haversineKm(
    { latitude: s.latitude, longitude: s.longitude },
    { latitude: c.lat, longitude: c.lng },
  );
}

// ── Region grouping (single-linkage clustering) ─────────────────────────────

type Region = {
  key: string; // deterministic key: sorted first-member spot id
  spots: Spot[];
  hasMustVisit: boolean;
  totalLoad: number; // sum(dwell + rough intra-travel estimate)
  transport: 'walk+transit' | 'car';
  lodging?: Spot; // assigned lodging anchor for this region
};

/**
 * Group spots into regions using single-linkage clustering.
 * Two spots belong to the same region if travel time (estimateLeg minutes)
 * to the nearest member is <= REGION_TRAVEL_THRESHOLD (180min).
 */
function groupRegions(spots: Spot[], mustIds: Set<string>): Region[] {
  if (spots.length === 0) return [];

  // Union-Find for single-linkage
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    let p = parent.get(x)!;
    while (p !== parent.get(p)!) p = parent.get(p)!;
    // Path compression
    let cur = x;
    while (cur !== p) {
      const next = parent.get(cur)!;
      parent.set(cur, p);
      cur = next;
    }
    return p;
  };
  const union = (a: string, b: string) => {
    const pa = find(a);
    const pb = find(b);
    if (pa !== pb) parent.set(pa, pb);
  };

  for (const s of spots) parent.set(s.id, s.id);

  // Single-linkage: merge if any pair of spots is <= threshold
  for (let i = 0; i < spots.length; i++) {
    for (let j = i + 1; j < spots.length; j++) {
      const min = estimateLeg(spots[i], spots[j]).minutes;
      if (min <= REGION_TRAVEL_THRESHOLD) {
        union(spots[i].id, spots[j].id);
      }
    }
  }

  // Collect into groups
  const groups = new Map<string, Spot[]>();
  for (const s of spots) {
    const root = find(s.id);
    const arr = groups.get(root) ?? [];
    arr.push(s);
    groups.set(root, arr);
  }

  // Build Region objects
  const regions: Region[] = [];
  for (const [, regionSpots] of groups) {
    // Sort spots deterministically for key generation
    const sortedIds = regionSpots.map((s) => s.id).sort();
    const key = sortedIds[0];

    // Estimate total load: sum dwell + rough intra travel
    let totalLoad = 0;
    for (const s of regionSpots) totalLoad += spotDwell(s);
    // Add rough travel estimate: NN chain travel
    if (regionSpots.length > 1) {
      const ordered = nearestNeighbourOrder([...regionSpots]);
      for (let i = 1; i < ordered.length; i++) {
        totalLoad += travelMin(ordered[i - 1], ordered[i]);
      }
    }

    // Transport inference: urban if any spot within 30km of a major city.
    // NOTE: forceTransport (from constraints) overrides this per-region
    // inference — applied later in planTrip after groupRegions returns.
    const isUrban = regionSpots.some((s) =>
      JP_MAJOR_CITIES.some(
        (city) =>
          haversineKm(
            { latitude: s.latitude, longitude: s.longitude },
            { latitude: city.lat, longitude: city.lng },
          ) <= 30,
      ),
    );

    regions.push({
      key,
      spots: regionSpots,
      hasMustVisit: regionSpots.some((s) => mustIds.has(s.id)),
      totalLoad,
      transport: isUrban ? 'walk+transit' : 'car',
    });
  }

  return regions;
}

// ── Agglomerative clustering ─────────────────────────────────────────────────

function clusterSpots(spots: Spot[], k: number): Spot[][] {
  if (spots.length <= k) return spots.map((s) => [s]);
  if (k <= 0) return [spots];

  // Each spot starts as its own cluster
  let clusters: Spot[][] = spots.map((s) => [s]);

  // Precompute distance matrix
  const dist = (a: Spot[], b: Spot[]): number => {
    // Average-linkage
    let sum = 0;
    for (const sa of a)
      for (const sb of b)
        sum += haversineKm(sa, sb);
    return sum / (a.length * b.length);
  };

  while (clusters.length > k) {
    let bestI = 0;
    let bestJ = 1;
    let bestDist = Infinity;
    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const d = dist(clusters[i], clusters[j]);
        if (d < bestDist) {
          bestDist = d;
          bestI = i;
          bestJ = j;
        }
      }
    }
    // Merge j into i
    clusters[bestI] = [...clusters[bestI], ...clusters[bestJ]];
    clusters.splice(bestJ, 1);
  }

  return clusters;
}

// ── Local search optimisation ────────────────────────────────────────────────

function optimiseDay(spots: Spot[], anchor?: Spot): Spot[] {
  if (spots.length <= 2) {
    // Even with ≤2 spots, pick the better order relative to anchor
    if (anchor && spots.length === 2) {
      const ab = dayMinutes(spots, anchor);
      const ba = dayMinutes([spots[1], spots[0]], anchor);
      return ba < ab ? [spots[1], spots[0]] : spots;
    }
    return spots;
  }

  // NN ordering anchored from lodging: start with the spot nearest to the hotel
  let ordered: Spot[];
  if (anchor) {
    // Pick the spot closest to anchor as the starting point for NN
    const remaining = [...spots];
    let bestIdx = 0;
    let bestKm = Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const d = travelMin(anchor, remaining[i]);
      if (d < bestKm) { bestKm = d; bestIdx = i; }
    }
    // Move best starting spot to front, then run NN
    [remaining[0], remaining[bestIdx]] = [remaining[bestIdx], remaining[0]];
    ordered = nearestNeighbourOrder(remaining);
  } else {
    ordered = nearestNeighbourOrder(spots);
  }

  let bestCost = dayMinutes(ordered, anchor);
  let improved = true;

  while (improved) {
    improved = false;
    for (let i = 0; i < ordered.length - 1; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        // 2-opt: reverse segment [i+1..j]
        const candidate = [
          ...ordered.slice(0, i + 1),
          ...ordered.slice(i + 1, j + 1).reverse(),
          ...ordered.slice(j + 1),
        ];
        const cost = dayMinutes(candidate, anchor);
        if (cost < bestCost) {
          ordered = candidate;
          bestCost = cost;
          improved = true;
        }
      }
    }
  }
  return ordered;
}

// ── Time-of-day awareness ──────────────────────────────────────────────────

const CATEGORY_PREFERRED_TIME: Record<string, number> = {
  Temple: 540,  // 9:00
  Nature: 540,
  Sight: 600,   // 10:00
  Cafe: 600,
  Food: 660,    // 11:00
  Shop: 720,    // 12:00
  Wellness: 720,
  Area: 720,
  Play: 720,
  Other: 720,
  Bar: 1080,    // 18:00
  Lodging: 1260, // 21:00
};

// ── Type-based meal-time heuristics (BUG 5) ─────────────────────────────────
// When a spot has NO opening-hours data, synthesize a "virtual earliest" and
// "preferred" time from its Google Places types. Real hours always win.

const MEAL_TYPE_EARLIEST: Record<string, number> = {
  breakfast_restaurant: 420, bakery: 420, brunch_restaurant: 420,
  cafe: 420, coffee_shop: 420,
  bar: 1020, pub: 1020, night_club: 1020, wine_bar: 1020,
  japanese_izakaya_restaurant: 1020, izakaya: 1020,
  sports_bar: 1020, brewpub: 1020,
};

const MEAL_TYPE_PREFERRED: Record<string, number> = {
  breakfast_restaurant: 540, bakery: 540, brunch_restaurant: 540,
  cafe: 540, coffee_shop: 540,
  bar: 1140, pub: 1140, night_club: 1200, wine_bar: 1140,
  japanese_izakaya_restaurant: 1080, izakaya: 1080,
  sports_bar: 1080, brewpub: 1080,
};

// For generic Food spots (restaurants etc.) without opening hours:
// earliest 660 (11:00), preferred 660 (lunch default).
const FOOD_EARLIEST = 660;
const FOOD_PREFERRED = 660;

function typeBasedTimes(s: Spot): { earliest: number; preferred: number } | undefined {
  // Only apply when no opening hours data
  if (s.openingHours && s.openingHours.length > 0) return undefined;
  const typeList = s.primaryType ? [s.primaryType, ...(s.types ?? [])] : (s.types ?? []);
  for (const t of typeList) {
    if (t in MEAL_TYPE_EARLIEST) {
      return { earliest: MEAL_TYPE_EARLIEST[t], preferred: MEAL_TYPE_PREFERRED[t] };
    }
  }
  // Generic Food category without specific type matches
  if (s.category === 'Food') {
    return { earliest: FOOD_EARLIEST, preferred: FOOD_PREFERRED };
  }
  if (s.category === 'Bar') {
    return { earliest: 1020, preferred: 1080 };
  }
  return undefined;
}

/**
 * Unified "virtual open time" helper.
 * Returns the effective earliest arrival minute for a spot, treating the
 * type-based floor (for hours-less Food/Bar/Cafe) identically to a real
 * opening time. If the spot has real openingHours, returns the open time
 * for the given dow (or first available). Returns undefined when no floor
 * applies (non-food spots without opening hours).
 *
 * reservedTimeMinutes: if the caller's MustVisit has an explicit timeMinutes,
 * that OVERRIDES the floor (user-set reservation always wins).
 */
function effectiveOpenMinutes(
  s: Spot,
  dow?: number,
  reservedTimeMinutes?: number,
): number | undefined {
  // Reserved time overrides all floors
  if (reservedTimeMinutes != null) return undefined;

  // Real opening hours take precedence
  if (s.openingHours && s.openingHours.length > 0) {
    let entry: typeof s.openingHours[0] | undefined;
    if (dow != null) {
      entry = s.openingHours.find(
        (h) => h.day === dow && !h.closed && h.open !== undefined,
      );
    }
    if (!entry) {
      entry = s.openingHours.find((h) => !h.closed && h.open !== undefined);
    }
    return entry?.open;
  }

  // Type-based virtual floor (hours-less spots)
  const tb = typeBasedTimes(s);
  return tb?.earliest;
}

function preferredStartTime(
  s: Spot,
  mustMap?: Map<string, MustVisit>,
  dow?: number,
): number {
  // Fix #1: If this spot has a reservation time, use it as the preferred start.
  if (mustMap) {
    const mv = mustMap.get(s.id);
    if (mv?.timeMinutes != null) return mv.timeMinutes;
  }
  // Fix #4: Filter opening hours by actual day-of-week when known.
  // For Food/Bar/Cafe with opening hours, use the LATER of open time and
  // category preferred time so restaurants aren't sorted to 9 AM just because
  // they open early. This is a sorting preference, not an hours override.
  if (s.openingHours) {
    let openTime: number | undefined;
    if (dow != null) {
      const dayEntry = s.openingHours.find((h) => h.day === dow && !h.closed && h.open !== undefined);
      if (dayEntry && dayEntry.open !== undefined) openTime = dayEntry.open;
    }
    if (openTime === undefined) {
      const openEntry = s.openingHours.find((h) => !h.closed && h.open !== undefined);
      if (openEntry && openEntry.open !== undefined) openTime = openEntry.open;
    }
    if (openTime !== undefined) {
      // For Food/Bar/Cafe, prefer category-appropriate times when the spot opens
      // early (e.g. bar opening at 10 AM). Only shift if there's ample room
      // before close (catPref + 2*dwell <= close to leave margin for travel).
      if (s.category === 'Bar' || s.category === 'Food' || s.category === 'Cafe') {
        const catPref = CATEGORY_PREFERRED_TIME[s.category];
        if (catPref !== undefined && openTime < catPref) {
          let closeTime = 1440;
          if (s.openingHours) {
            const closeEntry = dow != null
              ? s.openingHours.find((h) => h.day === dow && !h.closed && h.close !== undefined)
              : s.openingHours.find((h) => !h.closed && h.close !== undefined);
            if (closeEntry?.close !== undefined) closeTime = closeEntry.close;
          }
          const dwell = s.dwell ?? 60;
          // Only shift if there's generous room (3x dwell margin before close)
          if (catPref + dwell * 3 <= closeTime) {
            return catPref;
          }
        }
      }
      return openTime;
    }
  }
  // BUG 5: Use type-based preferred time when no opening hours
  const typeTimes = typeBasedTimes(s);
  if (typeTimes) return typeTimes.preferred;
  return CATEGORY_PREFERRED_TIME[s.category] ?? 720;
}

/** Step A: Stable-sort spots by preferred start time */
function timeBasedSort(
  spots: Spot[],
  mustMap?: Map<string, MustVisit>,
  dow?: number,
): Spot[] {
  // Stable sort: preserve relative order (from distance optimisation) for same-time spots
  const indexed = spots.map((s, i) => ({ s, i, pref: preferredStartTime(s, mustMap, dow) }));
  indexed.sort((a, b) => a.pref - b.pref || a.i - b.i);
  return indexed.map((x) => x.s);
}

/**
 * Step A1/2: 2-opt travel-time refinement on the time-sorted order.
 *
 * Runs AFTER timeBasedSort so the broad time-of-day ordering is set, but BEFORE
 * fixTimeViolations so opening-hours violations are still caught and repaired.
 *
 * Why here and not before timeBasedSort?  timeBasedSort is a full stable-sort by
 * preferred start time, so any 2-opt work done before it would be overwritten.
 * Running 2-opt after the sort lets us improve travel distance within the time-
 * ordered sequence.  fixTimeViolations then cleans up any opening-hours issues
 * the reordering might introduce.
 *
 * CONSTRAINT: If ANY spot on the day has a reserved time (MustVisit.timeMinutes),
 * we skip 2-opt for that day entirely.  Reserved-time spots get exact positions
 * from timeBasedSort, and 2-opt could move them into a slot where the clock
 * wouldn't match the reservation.  For <=10 spots/day this is a trivial cost.
 */
function travelOpt2(
  spots: Spot[],
  anchor: Spot | undefined,
  mustVisitMap: Map<string, MustVisit>,
  dow?: number,
): Spot[] {
  if (spots.length <= 2) return spots;

  // Skip if any spot has a reserved time — their position is clock-critical
  for (const s of spots) {
    const mv = mustVisitMap.get(s.id);
    if (mv?.timeMinutes != null) return spots;
  }

  // Pre-compute preferred start times so we only swap within the same time bucket.
  // This preserves the timeBasedSort ordering (temples before bars, etc.) while
  // improving travel distance among spots that share the same preferred window.
  const prefs = spots.map((s) => preferredStartTime(s, mustVisitMap, dow));

  let ordered = [...spots];
  let orderedPrefs = [...prefs];
  let bestCost = dayTravelOnly(ordered, anchor);
  let improved = true;
  let iters = 0;
  const MAX_ITERS = 50;

  while (improved && iters < MAX_ITERS) {
    improved = false;
    iters++;
    for (let i = 0; i < ordered.length - 1; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        // Only reverse segments where ALL spots share the same preferred time,
        // so the time-of-day ordering from timeBasedSort is never violated.
        let sameBucket = true;
        for (let k = i + 1; k <= j; k++) {
          if (orderedPrefs[k] !== orderedPrefs[i + 1]) { sameBucket = false; break; }
        }
        if (!sameBucket) continue;

        const candidate = [
          ...ordered.slice(0, i + 1),
          ...ordered.slice(i + 1, j + 1).reverse(),
          ...ordered.slice(j + 1),
        ];
        const cost = dayTravelOnly(candidate, anchor);
        if (cost < bestCost) {
          ordered = candidate;
          // Prefs within the reversed segment are all equal, so no update needed
          orderedPrefs = ordered.map((s) => preferredStartTime(s, mustVisitMap, dow));
          bestCost = cost;
          improved = true;
        }
      }
    }
  }
  return ordered;
}

/** Total travel minutes for a day (excluding dwell) — used by travelOpt2. */
function dayTravelOnly(spots: Spot[], anchor?: Spot): number {
  let total = 0;
  for (let i = 1; i < spots.length; i++) {
    total += travelMin(spots[i - 1], spots[i]);
  }
  if (anchor && spots.length > 0) {
    total += travelMin(anchor, spots[0]);
    total += travelMin(spots[spots.length - 1], anchor);
  }
  return total;
}

/** Step B: Simulate the day and fix opening-hours conflicts by swapping or dropping.
 *  BUG A2: Also enforces reserved-time (timeMinutes) as a hard appointment.
 *  If early, the simulation waits. If late (can't arrive in time), drops the
 *  lowest-value non-must spot(s) blocking the reservation. */
function fixTimeViolations(
  spots: Spot[],
  anchor: Spot | undefined,
  candidateIds: string[],
  dropReasons: Map<string, DropReason>,
  mustIds?: Set<string>,
  dow?: number,
  dayStart?: number,
  mustVisitMap?: Map<string, MustVisit>,
): Spot[] {
  const DAY_START = dayStart ?? 540; // 9:00
  const result = [...spots];
  let changed = true;

  // Helper: find the relevant opening-hours entry for a spot, preferring the
  // actual day-of-week when known (fix #4).
  const findOpenEntry = (s: Spot) => {
    if (!s.openingHours) return undefined;
    if (dow != null) {
      const dayEntry = s.openingHours.find(
        (h) => h.day === dow && !h.closed && h.open !== undefined && h.close !== undefined,
      );
      if (dayEntry) return dayEntry;
    }
    return s.openingHours.find((h) => !h.closed && h.open !== undefined && h.close !== undefined);
  };

  // BUG A2: Pre-pass — enforce reserved-time appointments.
  // Simulate clock, and if a reserved spot can't be reached in time,
  // drop preceding non-must spots until it can.
  if (mustVisitMap) {
    let reservedFixed = true;
    let reservedPasses = 0;
    while (reservedFixed && reservedPasses < result.length + 5) {
      reservedFixed = false;
      reservedPasses++;
      let clock = DAY_START;
      if (anchor && result.length > 0) {
        clock += travelMin(anchor, result[0]);
      }
      for (let i = 0; i < result.length; i++) {
        const spot = result[i];
        if (i > 0) clock += travelMin(result[i - 1], result[i]);

        // Check reserved time FIRST — reservation overrides type-based/opening-hour floors
        const mv = mustVisitMap.get(spot.id);
        if (mv?.timeMinutes != null) {
          if (clock <= mv.timeMinutes) {
            // We're early — wait until the reserved time (idle gap is fine)
            clock = mv.timeMinutes;
          } else {
            // We're LATE — can't make the reservation. Drop the lowest-value
            // non-must, non-reserved spot preceding this one to free up time.
            let worstIdx = -1;
            let worstScore = Infinity;
            for (let j = 0; j < i; j++) {
              const s = result[j];
              if (mustIds?.has(s.id)) continue;
              // Don't drop another reserved spot
              const mvJ = mustVisitMap.get(s.id);
              if (mvJ?.timeMinutes != null) continue;
              const score = priorityRating(s);
              if (score < worstScore) { worstScore = score; worstIdx = j; }
            }
            if (worstIdx >= 0) {
              const dropped = result.splice(worstIdx, 1)[0];
              candidateIds.push(dropped.id);
              dropReasons.set(dropped.id, 'overBudget');
              reservedFixed = true;
              break; // restart simulation
            }
            // No preceding spots to drop — try moving reserved spot earlier
            if (i > 0) {
              const [moved] = result.splice(i, 1);
              result.unshift(moved);
              reservedFixed = true;
              break; // restart simulation
            }
            // Already first — accept lateness as best-effort.
          }
        } else {
          // Non-reserved: apply unified floor (type-based OR real open time)
          const floor = effectiveOpenMinutes(spot, dow, undefined);
          if (floor !== undefined && clock < floor) clock = floor;
        }
        clock += spotDwell(spot);
      }
    }
  }

  // Multiple passes since a swap can create new conflicts
  let passes = 0;
  while (changed && passes < result.length) {
    changed = false;
    passes++;
    let clock = DAY_START;

    // Add anchor → first travel
    if (anchor && result.length > 0) {
      clock += travelMin(anchor, result[0]);
    }

    for (let i = 0; i < result.length; i++) {
      const spot = result[i];

      // Travel from previous spot (except first which used anchor travel above)
      if (i > 0) {
        clock += travelMin(result[i - 1], result[i]);
      }

      // BUG A2: Wait for reserved time (hard appointment) — checked FIRST
      // because reservation overrides type-based/opening-hour floors.
      const mvMain = mustVisitMap?.get(spot.id);
      if (mvMain?.timeMinutes != null && clock < mvMain.timeMinutes) {
        clock = mvMain.timeMinutes;
      }

      // Unified floor: type-based earliest OR real open time (skipped if reserved)
      const spotFloor = effectiveOpenMinutes(spot, dow, mvMain?.timeMinutes);
      if (spotFloor !== undefined && clock < spotFloor) {
        clock = spotFloor;
      }

      // Check opening hours for CLOSE time violation
      const openEntry = findOpenEntry(spot);
      if (openEntry) {
        const openTime = openEntry.open!;
        const closeTime = openEntry.close!;

        if (clock < openTime) {
          // Wait until open (belt-and-braces; effectiveOpenMinutes should have caught this)
          clock = openTime;
        }

        // Can't complete the visit if arrival + dwell runs past closing
        if (clock + spotDwell(spot) > closeTime) {
          // Fix #5 + #1: never drop or move a must-visit spot
          if (mustIds?.has(spot.id)) {
            // Keep it and continue — don't swap or drop
            clock += spotDwell(spot);
            continue;
          }

          // Can't visit here — try to swap with a later spot
          const oldSpot = result[i];
          let swapped = false;
          for (let j = i + 1; j < result.length; j++) {
            let testClock = DAY_START;
            if (anchor && i === 0) {
              testClock += travelMin(anchor, result[j]);
            } else if (i > 0) {
              testClock = clock - travelMin(result[i - 1], oldSpot);
              testClock += travelMin(result[i - 1], result[j]);
            }
            const jOpenEntry = findOpenEntry(result[j]);
            if (jOpenEntry) {
              if (testClock < jOpenEntry.open!) testClock = jOpenEntry.open!;
              if (testClock + spotDwell(result[j]) > jOpenEntry.close!) continue;
            }
            [result[i], result[j]] = [result[j], result[i]];
            swapped = true;
            changed = true;
            break;
          }

          if (!swapped) {
            // No swap works — drop this spot
            const dropped = result.splice(i, 1)[0];
            candidateIds.push(dropped.id);
            dropReasons.set(dropped.id, 'openingHoursConflict');
            changed = true;
            break; // restart pass
          }
          const swappedSpot = result[i];
          if (i > 0) {
            clock = clock - travelMin(result[i - 1], oldSpot) + travelMin(result[i - 1], swappedSpot);
          } else if (anchor) {
            clock = DAY_START + travelMin(anchor, swappedSpot);
          } else {
            clock = DAY_START;
          }
          const swappedOpen = findOpenEntry(swappedSpot);
          if (swappedOpen && swappedOpen.open !== undefined && clock < swappedOpen.open) {
            clock = swappedOpen.open;
          }
        }
      }

      // Advance clock by dwell
      clock += spotDwell(spot);
    }
  }

  return result;
}

// Try to rebalance: move spots between days if one is overloaded.
// Fix #14: When startDate is known, skip target days where the spot is closed.
function rebalanceDays(
  daySpots: Spot[][],
  budget: number,
  anchor?: Spot,
  startDate?: Date,
  dayIndexMap?: number[],
): Spot[][] {
  let improved = true;
  while (improved) {
    improved = false;
    for (let from = 0; from < daySpots.length; from++) {
      if (dayMinutes(daySpots[from], anchor) <= budget) continue;
      for (let s = daySpots[from].length - 1; s >= 0; s--) {
        const spot = daySpots[from][s];
        let bestTo = -1;
        let bestNewMin = Infinity;
        for (let to = 0; to < daySpots.length; to++) {
          if (to === from) continue;
          // Fix #14: skip days where this spot is closed
          if (startDate && dayIndexMap) {
            const targetDow = dateToDowOffset(startDate, dayIndexMap[to]);
            if (isClosedOn(spot, targetDow)) continue;
          }
          const newDay = [...daySpots[to], spot];
          const newMin = dayMinutes(newDay, anchor);
          if (newMin < budget && newMin < bestNewMin) {
            bestNewMin = newMin;
            bestTo = to;
          }
        }
        if (bestTo >= 0) {
          daySpots[bestTo].push(daySpots[from].splice(s, 1)[0]);
          improved = true;
          break;
        }
      }
    }
  }
  // BUG 4: Soft-balance within region — move spots from heaviest to lightest
  // day while ratio > 2x (or lightest is empty). Bounded to 50 iterations.
  let balanceIters = 0;
  const MAX_BALANCE_ITERS = 50;
  while (balanceIters < MAX_BALANCE_ITERS) {
    balanceIters++;
    const allDays = daySpots
      .map((ds, i) => ({ i, min: dayMinutes(ds, anchor), count: ds.length }));
    const nonEmpty = allDays.filter((d) => d.count > 0);
    if (nonEmpty.length < 1) break;
    const heaviest = nonEmpty.reduce((a, b) => a.min > b.min ? a : b);
    if (heaviest.count < 2) break;

    // Prefer filling empty days first, then balance non-empty
    const emptyDay = allDays.find((d) => d.count === 0);
    let lightest: typeof heaviest;
    if (emptyDay) {
      lightest = emptyDay;
    } else {
      if (nonEmpty.length < 2) break;
      lightest = nonEmpty.reduce((a, b) => a.min < b.min ? a : b);
      if (lightest.min <= 0 || heaviest.min / lightest.min <= 2.0) break;
    }
    if (heaviest.i === lightest.i) break;

    // Find best spot to move: minimize new ratio after transfer
    let bestIdx = -1;
    let bestNewRatio = Infinity;
    for (let si = 0; si < daySpots[heaviest.i].length; si++) {
      const spot = daySpots[heaviest.i][si];
      // Skip closed-on-target-day
      if (startDate && dayIndexMap) {
        const targetDow = dateToDowOffset(startDate, dayIndexMap[lightest.i]);
        if (isClosedOn(spot, targetDow)) continue;
      }
      // Don't move if target would exceed budget
      const newTargetMin = dayMinutes([...daySpots[lightest.i], spot], anchor);
      if (newTargetMin > budget) continue;
      // Compute new heaviest after removing this spot
      const remaining = [...daySpots[heaviest.i]];
      remaining.splice(si, 1);
      const newHeaviestMin = dayMinutes(remaining, anchor);
      // New ratio = max(newHeaviest, newTarget) / min(newHeaviest, newTarget)
      const hi = Math.max(newHeaviestMin, newTargetMin);
      const lo = Math.min(newHeaviestMin, newTargetMin);
      const ratio = lo > 0 ? hi / lo : 999;
      if (ratio < bestNewRatio) {
        bestNewRatio = ratio;
        bestIdx = si;
      }
    }
    if (bestIdx < 0) break;
    // Only move if it actually improves the ratio
    if (bestNewRatio >= heaviest.min / lightest.min) break;

    daySpots[lightest.i].push(daySpots[heaviest.i].splice(bestIdx, 1)[0]);
  }

  return daySpots;
}

// ── Per-region day planning ─────────────────────────────────────────────────

/**
 * Plan a single region's days.  This is the old main-engine logic extracted
 * into a helper so it can be called per-region.  Returns the day slots (length
 * = allocatedDays) and the candidates/dropReasons it produced.
 */
function planRegionDays(
  regionSpots: Spot[],
  allocatedDays: number,
  constraints: TripConstraints,
  lodgingSpot: Spot | undefined,
  startDate: Date | undefined,
  dayOffset: number, // offset into the overall trip for day-of-week calc
  dayStartForDay: (globalDayIndex: number) => number,
): {
  daySlots: Spot[][];
  candidates: string[];
  dropReasons: Map<string, DropReason>;
} {
  const spotMap = new Map(regionSpots.map((s) => [s.id, s]));
  const numDays = allocatedDays;

  // Separate non-plannable spots (dwell = null lodging that is NOT the anchor)
  const lodgingId = lodgingSpot?.id;
  const nonPlannable: string[] = [];
  const plannable: Spot[] = [];
  for (const s of regionSpots) {
    if (s.id === lodgingId) continue; // anchor handled separately
    if (s.dwell == null && s.category === 'Lodging') {
      nonPlannable.push(s.id);
      continue;
    }
    plannable.push(s);
  }

  const candidates: string[] = [...nonPlannable];
  const dropReasons = new Map<string, DropReason>();
  for (const id of nonPlannable) dropReasons.set(id, 'noDwell');

  if (plannable.length === 0) {
    return {
      daySlots: Array.from({ length: numDays }, () => []),
      candidates,
      dropReasons,
    };
  }

  // ── Tier 0: Must-visit + Full-day ──────────────────────────────────────

  const mustIds = new Set(constraints.mustVisit.map((m) => m.spotId));
  const mustByDay = new Map<number, MustVisit[]>();
  const mustUnassigned: MustVisit[] = [];

  for (const mv of constraints.mustVisit) {
    if (!spotMap.has(mv.spotId)) continue; // not in this region
    if (mv.dayIndex !== undefined && mv.dayIndex < numDays) {
      const arr = mustByDay.get(mv.dayIndex) ?? [];
      arr.push(mv);
      mustByDay.set(mv.dayIndex, arr);
    } else {
      mustUnassigned.push(mv);
    }
  }

  // Detect full-day spots
  const fullDaySpots: Spot[] = [];
  const regularSpots: Spot[] = [];
  for (const s of plannable) {
    if (isFullDay(s)) {
      fullDaySpots.push(s);
    } else {
      regularSpots.push(s);
    }
  }

  // Initialise day slots
  const daySlots: Spot[][] = Array.from({ length: numDays }, () => []);
  const fullDayFlags = new Set<number>();

  // Place full-day spots
  const fullDayMust = fullDaySpots.filter((s) => mustIds.has(s.id));
  const fullDayOther = fullDaySpots.filter((s) => !mustIds.has(s.id));
  const fullDayQueue = [...fullDayMust, ...fullDayOther];

  // BUG A1: Count non-full-day must-visits that need their own day slot.
  // Reserve at least 1 day per non-full-day must-visit so full-day non-musts
  // don't consume all available days.
  const nonFullDayMusts = regularSpots.filter((s) => mustIds.has(s.id));
  // Days reserved for non-full-day musts (they may share a day, so reserve
  // at least 1 day if any non-full-day musts exist, regardless of count).
  const daysReservedForMusts = nonFullDayMusts.length > 0 ? 1 : 0;
  const maxFullDaySlots = numDays - daysReservedForMusts;

  for (const fd of fullDayQueue) {
    let placed = false;
    const fullDayMustConstraint = constraints.mustVisit.find((mv) => mv.spotId === fd.id);
    // A user-pinned full-day place owns its requested day. If another full-day
    // must is pinned there too, retain both and let the UI surface the honest
    // over-capacity conflict instead of silently dropping a must-visit.
    if (
      fullDayMustConstraint?.dayIndex !== undefined
      && fullDayMustConstraint.dayIndex >= 0
      && fullDayMustConstraint.dayIndex < numDays
    ) {
      const pinnedDay = fullDayMustConstraint.dayIndex;
      if (!daySlots[pinnedDay].some((spot) => spot.id === fd.id)) {
        daySlots[pinnedDay].push(fd);
      }
      fullDayFlags.add(pinnedDay);
      placed = true;
    }
    // Non-must full-day spots: don't exceed maxFullDaySlots
    if (!placed && !mustIds.has(fd.id) && fullDayFlags.size >= maxFullDaySlots) {
      candidates.push(fd.id); dropReasons.set(fd.id, 'noRoom');
      continue;
    }
    for (let d = 0; !placed && d < numDays; d++) {
      if (fullDayFlags.has(d)) continue;
      if (daySlots[d].length > 0) continue;
      if (startDate) {
        const tripDate = new Date(startDate);
        tripDate.setDate(tripDate.getDate() + dayOffset + d);
        if (isClosedOn(fd, dateToDow(tripDate))) continue;
      }
      daySlots[d].push(fd);
      fullDayFlags.add(d);
      placed = true;
      break;
    }
    if (!placed) {
      if (mustIds.has(fd.id)) {
        for (let d = 0; d < numDays; d++) {
          if (!fullDayFlags.has(d)) {
            daySlots[d] = [fd];
            fullDayFlags.add(d);
            placed = true;
            break;
          }
        }
        if (!placed) {
          let leastLoadedDay = 0;
          for (let d = 1; d < numDays; d++) {
            if (daySlots[d].length < daySlots[leastLoadedDay].length) leastLoadedDay = d;
          }
          daySlots[leastLoadedDay].push(fd);
          fullDayFlags.add(leastLoadedDay);
          placed = true;
        }
      }
      if (!placed) { candidates.push(fd.id); dropReasons.set(fd.id, 'noRoom'); }
    }
  }

  // Place day-assigned must-visit
  for (const [dayIdx, mvs] of mustByDay) {
    if (fullDayFlags.has(dayIdx)) {
      for (const mv of mvs) {
        if (!daySlots[dayIdx].some((s) => s.id === mv.spotId)) {
          candidates.push(mv.spotId);
          dropReasons.set(mv.spotId, 'fullDayConflict');
        }
      }
      continue;
    }
    for (const mv of mvs) {
      const spot = spotMap.get(mv.spotId);
      if (spot && !daySlots[dayIdx].some((s) => s.id === spot.id)) {
        daySlots[dayIdx].push(spot);
      }
    }
  }

  // Place day-unassigned must-visit
  for (const mv of mustUnassigned) {
    const spot = spotMap.get(mv.spotId);
    if (!spot || daySlots.some((d) => d.some((s) => s.id === mv.spotId))) continue;
    if (isFullDay(spot)) continue;
    let bestDay = -1;
    let bestCount = Infinity;
    for (let d = 0; d < numDays; d++) {
      if (fullDayFlags.has(d)) continue;
      if (startDate && isClosedOn(spot, dateToDowOffset(startDate, dayOffset + d))) continue;
      if (daySlots[d].length < bestCount) {
        bestCount = daySlots[d].length;
        bestDay = d;
      }
    }
    if (bestDay >= 0) daySlots[bestDay].push(spot);
  }

  // ── Tier 2: Closed days + Opening hours ────────────────────────────────

  const remaining: Spot[] = [];
  const placed = new Set(daySlots.flat().map((s) => s.id));

  for (const s of regularSpots) {
    if (placed.has(s.id)) continue;
    if (mustIds.has(s.id)) {
      remaining.push(s);
      continue;
    }
    if (startDate && s.openingHours) {
      let hasOpenDay = false;
      for (let d = 0; d < numDays; d++) {
        if (fullDayFlags.has(d)) continue;
        const tripDate = new Date(startDate);
        tripDate.setDate(tripDate.getDate() + dayOffset + d);
        if (!isClosedOn(s, dateToDow(tripDate))) {
          hasOpenDay = true;
          break;
        }
      }
      if (!hasOpenDay) {
        candidates.push(s.id);
        dropReasons.set(s.id, 'closedAllDays');
        continue;
      }
    }
    remaining.push(s);
  }

  // ── Tier 3: Geo outliers ───────────────────────────────────────────────

  const allRemaining = [...remaining];
  const c = centroid(allRemaining);
  const distances = allRemaining.map((s) => ({
    spot: s,
    dist: distToCentroid(s, c),
  }));

  const sorted = [...distances].sort((a, b) => a.dist - b.dist);
  const median = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)].dist : 0;
  const outlierThreshold = Math.max(median * 2, 5);

  const outliers: Spot[] = [];
  const nonOutliers: Spot[] = [];
  for (const d of distances) {
    if (d.dist > outlierThreshold && !mustIds.has(d.spot.id)) {
      outliers.push(d.spot);
    } else {
      nonOutliers.push(d.spot);
    }
  }

  // The user explicitly selected these places. Category repetition (for
  // example several sights or cafés) is not a valid reason to discard them;
  // only real capacity, hours, reservation, or distance constraints may do so.
  const toPlace: Spot[] = [...nonOutliers];

  toPlace.push(...outliers);

  // ── Fill days: cluster + assign ────────────────────────────────────────

  const availableDays: number[] = [];
  for (let d = 0; d < numDays; d++) {
    if (!fullDayFlags.has(d)) availableDays.push(d);
  }

  if (availableDays.length === 0) {
    // All days are full-day-flagged. Must-visit spots still need placement:
    // force them into the least-loaded full-day slot (accept over-budget).
    for (const s of toPlace) {
      if (mustIds.has(s.id)) {
        // Place on the day with the fewest spots
        let bestDay = 0;
        let bestCount = Infinity;
        for (let d = 0; d < numDays; d++) {
          if (daySlots[d].length < bestCount) { bestCount = daySlots[d].length; bestDay = d; }
        }
        daySlots[bestDay].push(s);
      } else {
        candidates.push(s.id); dropReasons.set(s.id, 'noRoom');
      }
    }
  } else {
    const unplaced = toPlace.filter((s) => !placed.has(s.id));

    if (unplaced.length > 0) {
      const clusters = clusterSpots(unplaced, availableDays.length);

      const assignedClusters = new Set<number>();
      const assignedDays = new Set<number>();

      for (const dayIdx of availableDays) {
        if (daySlots[dayIdx].length === 0) continue;
        const dayCenter = centroid(daySlots[dayIdx]);
        let bestCluster = -1;
        let bestDist = Infinity;
        for (let ci = 0; ci < clusters.length; ci++) {
          if (assignedClusters.has(ci)) continue;
          const clCenter = centroid(clusters[ci]);
          const d = haversineKm(
            { latitude: dayCenter.lat, longitude: dayCenter.lng },
            { latitude: clCenter.lat, longitude: clCenter.lng },
          );
          if (d < bestDist) {
            bestDist = d;
            bestCluster = ci;
          }
        }
        if (bestCluster >= 0) {
          daySlots[dayIdx].push(...clusters[bestCluster]);
          assignedClusters.add(bestCluster);
          assignedDays.add(dayIdx);
        }
      }

      let emptyDayIdx = 0;
      for (let ci = 0; ci < clusters.length; ci++) {
        if (assignedClusters.has(ci)) continue;
        while (emptyDayIdx < availableDays.length && assignedDays.has(availableDays[emptyDayIdx])) {
          emptyDayIdx++;
        }
        if (emptyDayIdx < availableDays.length) {
          daySlots[availableDays[emptyDayIdx]].push(...clusters[ci]);
          assignedDays.add(availableDays[emptyDayIdx]);
          emptyDayIdx++;
        } else {
          let minDay = availableDays[0];
          let minTime = Infinity;
          for (const d of availableDays) {
            const t = dayMinutes(daySlots[d]);
            if (t < minTime) {
              minTime = t;
              minDay = d;
            }
          }
          daySlots[minDay].push(...clusters[ci]);
        }
      }
    }

    // ── Tier 2 (pass 2): Respect closed days within assigned days ────────

    if (startDate) {
      for (const dayIdx of availableDays) {
        const tripDate = new Date(startDate);
        tripDate.setDate(tripDate.getDate() + dayOffset + dayIdx);
        const dow = dateToDow(tripDate);

        const open: Spot[] = [];
        const closed: Spot[] = [];
        for (const s of daySlots[dayIdx]) {
          if (isClosedOn(s, dow) && !mustIds.has(s.id)) {
            closed.push(s);
          } else {
            open.push(s);
          }
        }

        if (closed.length > 0) {
          daySlots[dayIdx] = open;
          for (const cs of closed) {
            let relocated = false;
            for (const otherDay of availableDays) {
              if (otherDay === dayIdx) continue;
              const otherDate = new Date(startDate);
              otherDate.setDate(otherDate.getDate() + dayOffset + otherDay);
              if (!isClosedOn(cs, dateToDow(otherDate))) {
                daySlots[otherDay].push(cs);
                relocated = true;
                break;
              }
            }
            if (!relocated) { candidates.push(cs.id); dropReasons.set(cs.id, 'closedAllDays'); }
          }
        }
      }
    }

    // ── Budget enforcement: drop overflow to candidates ──────────────────

    for (const dayIdx of availableDays) {
      daySlots[dayIdx] = optimiseDay(daySlots[dayIdx], lodgingSpot);

      while (dayMinutes(daySlots[dayIdx], lodgingSpot) > DAY_BUDGET && daySlots[dayIdx].length > 1) {
        let worstIdx = -1;
        let worstScore = Infinity;
        for (let i = 0; i < daySlots[dayIdx].length; i++) {
          const s = daySlots[dayIdx][i];
          if (mustIds.has(s.id)) continue;
          const score = priorityRating(s) - marginalTravel(daySlots[dayIdx], i, lodgingSpot) / DETOUR_RATING_DIVISOR;
          if (score < worstScore) {
            worstScore = score;
            worstIdx = i;
          }
        }
        if (worstIdx === -1) break;
        const droppedId = daySlots[dayIdx][worstIdx].id;
        candidates.push(droppedId);
        dropReasons.set(droppedId, 'overBudget');
        daySlots[dayIdx].splice(worstIdx, 1);
        daySlots[dayIdx] = optimiseDay(daySlots[dayIdx], lodgingSpot);
      }
    }

    // ── Time-of-day: sort by preferred time + fix violations ────────────

    const mustVisitMap = new Map<string, MustVisit>();
    for (const mv of constraints.mustVisit) mustVisitMap.set(mv.spotId, mv);

    for (const dayIdx of availableDays) {
      const dow = startDate
        ? dateToDowOffset(startDate, dayOffset + dayIdx)
        : undefined;
      daySlots[dayIdx] = timeBasedSort(daySlots[dayIdx], mustVisitMap, dow);
      daySlots[dayIdx] = travelOpt2(daySlots[dayIdx], lodgingSpot, mustVisitMap, dow);
      daySlots[dayIdx] = fixTimeViolations(
        daySlots[dayIdx], lodgingSpot, candidates, dropReasons, mustIds, dow, dayStartForDay(dayOffset + dayIdx), mustVisitMap,
      );
    }

    // ── Rebalance across days (within this region only) ──────────────────

    const actualDayIndices = availableDays.map((d) => dayOffset + d);
    const availableSlots = availableDays.map((d) => daySlots[d]);
    rebalanceDays(availableSlots, DAY_BUDGET, lodgingSpot, startDate, actualDayIndices);
    for (let i = 0; i < availableDays.length; i++) {
      daySlots[availableDays[i]] = optimiseDay(availableSlots[i], lodgingSpot);
    }

    // ── Post-rebalance time-of-day pass ───────────────────────────────────

    for (const dayIdx of availableDays) {
      const dow = startDate
        ? dateToDowOffset(startDate, dayOffset + dayIdx)
        : undefined;
      daySlots[dayIdx] = timeBasedSort(daySlots[dayIdx], mustVisitMap, dow);
      daySlots[dayIdx] = travelOpt2(daySlots[dayIdx], lodgingSpot, mustVisitMap, dow);
      daySlots[dayIdx] = fixTimeViolations(
        daySlots[dayIdx], lodgingSpot, candidates, dropReasons, mustIds, dow, dayStartForDay(dayOffset + dayIdx), mustVisitMap,
      );
    }

    // ── Empty-day repair (within region) ─────────────────────────────────
    {
      const mustVisitMap2 = new Map<string, MustVisit>();
      for (const mv of constraints.mustVisit) mustVisitMap2.set(mv.spotId, mv);

      let repaired = true;
      while (repaired) {
        repaired = false;
        let emptyDay = -1;
        for (const d of availableDays) {
          if (daySlots[d].length === 0) { emptyDay = d; break; }
        }
        if (emptyDay < 0) break;

        let richestDay = -1;
        let richestCount = 0;
        for (const d of availableDays) {
          if (daySlots[d].length > richestCount) {
            richestCount = daySlots[d].length;
            richestDay = d;
          }
        }
        if (richestDay < 0 || richestCount < 2) break;

        const targetDow = startDate
          ? dateToDowOffset(startDate, dayOffset + emptyDay)
          : undefined;

        // Rank all movable spots by marginal travel (ascending)
        const movable: { idx: number; harm: number }[] = [];
        for (let i = 0; i < daySlots[richestDay].length; i++) {
          const s = daySlots[richestDay][i];
          const mv = mustVisitMap2.get(s.id);
          if (mv?.dayIndex !== undefined && mv.dayIndex === richestDay) continue;
          if (targetDow !== undefined && isClosedOn(s, targetDow)) continue;
          movable.push({ idx: i, harm: marginalTravel(daySlots[richestDay], i, lodgingSpot) });
        }
        if (movable.length === 0) break;
        movable.sort((a, b) => a.harm - b.harm);

        let moveSucceeded = false;
        for (const candidate of movable) {
          // Snapshot state in case the move fails (fixTimeViolations drops the spot)
          const richSnap = [...daySlots[richestDay]];
          const emptySnap = [...daySlots[emptyDay]];
          const candidatesSnap = [...candidates];

          const [moved] = daySlots[richestDay].splice(candidate.idx, 1);
          daySlots[emptyDay].push(moved);

          for (const d of [richestDay, emptyDay]) {
            const dowD = startDate
              ? dateToDowOffset(startDate, dayOffset + d)
              : undefined;
            daySlots[d] = optimiseDay(daySlots[d], lodgingSpot);
            daySlots[d] = timeBasedSort(daySlots[d], mustVisitMap2, dowD);
            daySlots[d] = travelOpt2(daySlots[d], lodgingSpot, mustVisitMap2, dowD);
            daySlots[d] = fixTimeViolations(
              daySlots[d], lodgingSpot, candidates, dropReasons, mustIds, dowD, dayStartForDay(dayOffset + d), mustVisitMap2,
            );
          }

          // Check if the empty day is still empty (move was dropped)
          if (daySlots[emptyDay].length > 0) {
            moveSucceeded = true;
            break;
          }
          // Revert
          daySlots[richestDay] = richSnap;
          daySlots[emptyDay] = emptySnap;
          candidates.length = 0;
          candidates.push(...candidatesSnap);
        }
        if (!moveSucceeded) break;
        repaired = true;
      }
    }
  }

  return { daySlots, candidates, dropReasons };
}

// ── Main engine ──────────────────────────────────────────────────────────────

export async function planTrip(
  allSpots: Spot[],
  numDays: number,
  constraints: TripConstraints,
): Promise<EngineResult> {
  // Guard numDays: callers pass a positive integer, but defend against 0,
  // negative, fractional or non-finite input by clamping to at least 1 day.
  numDays = Number.isFinite(numDays) ? Math.max(1, Math.floor(numDays)) : 1;

  const spotMap = new Map(allSpots.map((s) => [s.id, s]));
  const startDate = constraints.startDate
    ? new Date(`${constraints.startDate}T00:00:00`)
    : undefined;

  const defaultDayStart = constraints.dayStartMinutes ?? 540;
  const dayStartFor = (dayIndex: number): number =>
    constraints.dayStartMinutesByDay?.[dayIndex] ?? defaultDayStart;
  const dayEnd = constraints.dayEndMinutes;
  // Use the shortest configured day for the extra-days estimate.
  const latestDayStart = Math.max(
    defaultDayStart,
    ...(constraints.dayStartMinutesByDay ?? []),
  );
  const effectiveBudget = dayEnd != null
    ? Math.min(DAY_BUDGET, dayEnd - latestDayStart)
    : DAY_BUDGET;

  // ── Unify lodging IDs ──────────────────────────────────────────────────
  // Merge lodgingSpotId into lodgingSpotIds (union) for uniform handling.
  const allLodgingIds = new Set<string>();
  if (constraints.lodgingSpotId) allLodgingIds.add(constraints.lodgingSpotId);
  if (constraints.lodgingSpotIds) {
    for (const id of constraints.lodgingSpotIds) allLodgingIds.add(id);
  }

  const mustIds = new Set(constraints.mustVisit.map((m) => m.spotId));

  // ── Separate non-plannable + pull out lodging spots ────────────────────
  const nonPlannable: string[] = [];
  const plannable: Spot[] = [];
  for (const s of allSpots) {
    if (allLodgingIds.has(s.id)) continue; // lodging pulled out as anchors
    if (s.dwell == null && s.category === 'Lodging') {
      nonPlannable.push(s.id);
      continue;
    }
    plannable.push(s);
  }

  if (plannable.length === 0) {
    return {
      days: Array.from({ length: numDays }, () => ({ spotIds: [], totalMinutes: 0 })),
      candidates: nonPlannable,
      candidateReasons: nonPlannable.map((id) => ({ id, reason: 'noDwell' as DropReason })),
      usedLlm: false,
      assumptions: { interRegionFlight: false, regions: [] },
      dayLodging: Array.from({ length: numDays }, () => null),
    };
  }

  // ── REGION GROUPING ────────────────────────────────────────────────────
  // Group plannable spots into regions using single-linkage clustering
  // with a 180min travel threshold.

  let regions = groupRegions(plannable, mustIds);

  // ── Apply forceTransport override (chips UI) ─────────────────────────
  if (constraints.forceTransport) {
    for (const region of regions) {
      region.transport = constraints.forceTransport;
    }
  }

  // ── Assign lodgings to regions ─────────────────────────────────────────
  // Each lodging is assigned to the region whose centroid it is nearest to.
  // SAME-REGION RULE: when multiple lodgings map to the same region, only the
  // one closest to the region centroid becomes the anchor. The others are
  // re-inserted as regular plannable spots with a 30min default dwell.
  const lodgingSpots = [...allLodgingIds].map((id) => spotMap.get(id)).filter((s): s is Spot => !!s);

  // Group lodgings by target region — with distance sanity check.
  // A lodging may anchor a region ONLY if travel from the lodging to the nearest
  // member spot of that region is <= REGION_TRAVEL_THRESHOLD (180min). Otherwise
  // the lodging is "too far" and must not anchor anything.
  const lodgingsByRegion = new Map<Region, Spot[]>();
  const tooFarLodgings: Spot[] = [];
  for (const lodging of lodgingSpots) {
    let bestRegion: Region | undefined;
    let bestTravelMin = Infinity;
    for (const region of regions) {
      if (region.spots.length === 0) continue; // skip empty synthetic regions
      // Find travel to the nearest member spot (same metric as groupRegions)
      for (const spot of region.spots) {
        const tMin = estimateLeg(lodging, spot).minutes;
        if (tMin < bestTravelMin) {
          bestTravelMin = tMin;
          bestRegion = region;
        }
      }
    }
    // Distance sanity: only assign if within the linkage threshold
    if (bestRegion && bestTravelMin <= REGION_TRAVEL_THRESHOLD) {
      const arr = lodgingsByRegion.get(bestRegion) ?? [];
      arr.push(lodging);
      lodgingsByRegion.set(bestRegion, arr);
    } else if (regions.length === 0) {
      // No regions exist (all input is lodging) — create a synthetic region
      const syntheticRegion: Region = {
        key: lodging.id,
        spots: [],
        hasMustVisit: mustIds.has(lodging.id),
        totalLoad: 0,
        transport: 'walk+transit',
      };
      regions.push(syntheticRegion);
      const arr = lodgingsByRegion.get(syntheticRegion) ?? [];
      arr.push(lodging);
      lodgingsByRegion.set(syntheticRegion, arr);
    } else {
      // Lodging too far from every region — surface in candidates with 'tooFar'
      tooFarLodgings.push(lodging);
    }
  }

  // For each region, pick the closest lodging as anchor; demote the rest.
  for (const [region, lodgings] of lodgingsByRegion) {
    if (lodgings.length === 1) {
      region.lodging = lodgings[0];
    } else {
      // Deterministically pick the one closest to the region centroid.
      const rc = centroid(region.spots);
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < lodgings.length; i++) {
        const d = haversineKm(
          { latitude: lodgings[i].latitude, longitude: lodgings[i].longitude },
          { latitude: rc.lat, longitude: rc.lng },
        );
        if (d < bestDist || (d === bestDist && lodgings[i].id < lodgings[bestIdx].id)) {
          bestDist = d;
          bestIdx = i;
        }
      }
      region.lodging = lodgings[bestIdx];
      // Re-insert losers as regular spots with a 30min dwell.
      for (let i = 0; i < lodgings.length; i++) {
        if (i === bestIdx) continue;
        const demoted = { ...lodgings[i], dwell: lodgings[i].dwell ?? 30 };
        region.spots.push(demoted);
        plannable.push(demoted);
      }
    }
  }

  // ── DAY ALLOCATION TO REGIONS ──────────────────────────────────────────

  const candidates: string[] = [...nonPlannable];
  const dropReasons = new Map<string, DropReason>();
  for (const id of nonPlannable) dropReasons.set(id, 'noDwell');

  // Surface too-far lodgings in candidates so the user sees them
  for (const lodging of tooFarLodgings) {
    candidates.push(lodging.id);
    dropReasons.set(lodging.id, 'tooFar');
  }

  let suggestion: string | undefined;

  if (regions.length > numDays) {
    // Too many regions — keep must-visit regions with TOP priority, then by
    // total load descending. Drop from must-less regions first.
    regions.sort((a, b) => {
      if (a.hasMustVisit !== b.hasMustVisit) return a.hasMustVisit ? -1 : 1;
      return b.totalLoad - a.totalLoad;
    });

    const kept = regions.slice(0, numDays);
    const dropped = regions.slice(numDays);

    // Drop all spots from excess regions. Must-visit spots in dropped
    // regions go to candidates with 'tooFar' (never vanish/skip).
    for (const region of dropped) {
      for (const s of region.spots) {
        candidates.push(s.id);
        dropReasons.set(s.id, 'tooFar');
      }
    }

    // Suggestion: how many extra days needed
    const extraDays = regions.length - numDays;
    suggestion = `+${extraDays}d`;

    regions = kept;
  }

  // Order regions west→east (by centroid longitude) for deterministic ordering
  regions.sort((a, b) => {
    const ca = centroid(a.spots);
    const cb = centroid(b.spots);
    return ca.lng - cb.lng;
  });

  // Allocate days proportionally to each region's total load
  const totalLoad = regions.reduce((sum, r) => sum + r.totalLoad, 0);
  const dayAllocs = new Array(regions.length).fill(0);

  if (regions.length === 1) {
    dayAllocs[0] = numDays;
  } else {
    // Minimum 1 day per region
    let remaining = numDays;
    for (let i = 0; i < regions.length; i++) {
      dayAllocs[i] = 1;
      remaining--;
    }
    // Distribute remaining days proportionally
    if (remaining > 0 && totalLoad > 0) {
      // Score each region by load; give extra days to heaviest
      const loads = regions.map((r) => r.totalLoad);
      while (remaining > 0) {
        // Give one day to the region with highest load-per-allocated-day
        let bestIdx = 0;
        let bestRatio = -1;
        for (let i = 0; i < regions.length; i++) {
          const ratio = loads[i] / dayAllocs[i];
          if (ratio > bestRatio) {
            bestRatio = ratio;
            bestIdx = i;
          }
        }
        dayAllocs[bestIdx]++;
        remaining--;
      }
    }
  }

  // ── BUG A1 FIX: Global dayIndex → region-local conversion ──────────────────
  // The global dayIndex in MustVisit refers to the overall trip day (0-based).
  // Each region occupies a contiguous slice of trip days [offset, offset+alloc).
  // The conversion to region-local dayIndex happens below when planRegionDays is
  // called. If a pinned dayIndex falls outside the region's range, the must is
  // treated as unassigned within that region (placed on the lightest day).
  // This is intentional: when regions > 1, some pinned days may be unsatisfiable
  // due to geographic constraints — the engine does its best without reordering.

  // ── Plan each region independently ─────────────────────────────────────
  // Convert global dayIndex to region-local dayIndex in constraints
  // so planRegionDays sees local indices.

  const allDaySlots: Spot[][] = [];
  let dayOffset = 0;

  const regionAssumptions: EngineAssumptions['regions'] = [];

  for (let ri = 0; ri < regions.length; ri++) {
    const region = regions[ri];
    const allocDays = dayAllocs[ri];

    // BUG A1: Convert global dayIndex to region-local dayIndex.
    // A must with global dayIndex X in this region (offset=dayOffset, alloc=allocDays)
    // becomes local dayIndex = X - dayOffset (if X is within [dayOffset, dayOffset+allocDays)).
    // If X is outside the region's range, drop the dayIndex (treat as unassigned within region).
    const localConstraints: TripConstraints = {
      ...constraints,
      mustVisit: constraints.mustVisit.map((mv) => {
        if (mv.dayIndex === undefined) return mv;
        const localDay = mv.dayIndex - dayOffset;
        if (localDay >= 0 && localDay < allocDays) {
          return { ...mv, dayIndex: localDay };
        }
        // dayIndex outside this region's range — drop the pin (unassigned)
        return { ...mv, dayIndex: undefined };
      }),
    };

    const result = planRegionDays(
      region.spots,
      allocDays,
      localConstraints,
      region.lodging,
      startDate,
      dayOffset,
      dayStartFor,
    );

    // Collect candidates/dropReasons
    for (const id of result.candidates) {
      if (!candidates.includes(id)) candidates.push(id);
    }
    for (const [id, reason] of result.dropReasons) {
      if (!dropReasons.has(id)) dropReasons.set(id, reason);
    }

    // Append day slots
    for (const ds of result.daySlots) {
      allDaySlots.push(ds);
    }

    regionAssumptions.push({
      spotIds: region.spots.map((s) => s.id),
      days: allocDays,
      transport: region.transport,
      lodgingSpotId: region.lodging?.id,
    });

    dayOffset += allocDays;
  }

  // Pad if total allocated < numDays (shouldn't happen but be safe)
  while (allDaySlots.length < numDays) {
    allDaySlots.push([]);
  }

  // ── BUG 2: Cross-region empty-day transfer ─────────────────────────────
  // After planning all regions, if some region has an empty allocated day
  // AND another region dropped spots or is over budget, transfer the spare
  // day and re-plan both. Max 3 iterations, deterministic order.
  if (regions.length > 1) {
    for (let xferIter = 0; xferIter < 3; xferIter++) {
      // Find a region with an empty day (donor)
      let donorIdx = -1;
      let recipientIdx = -1;

      // Compute region→day ranges
      const regionDayRanges: { start: number; end: number }[] = [];
      {
        let off = 0;
        for (let ri = 0; ri < regions.length; ri++) {
          regionDayRanges.push({ start: off, end: off + dayAllocs[ri] });
          off += dayAllocs[ri];
        }
      }

      // Find donor: region with an empty day AND dayAllocs > 1
      for (let ri = 0; ri < regions.length; ri++) {
        if (dayAllocs[ri] <= 1) continue;
        const range = regionDayRanges[ri];
        let hasEmpty = false;
        for (let d = range.start; d < range.end; d++) {
          if (allDaySlots[d].length === 0) { hasEmpty = true; break; }
        }
        if (hasEmpty) { donorIdx = ri; break; }
      }
      if (donorIdx < 0) break;

      // Find recipient: region that dropped spots (overBudget/noRoom/categoryDup),
      // is over budget, or has the highest spots-per-day ratio (most congested).
      let bestRecipient = -1;
      let bestRecipientScore = 0;
      for (let ri = 0; ri < regions.length; ri++) {
        if (ri === donorIdx) continue;
        const regionSpotIds = new Set(regions[ri].spots.map((s) => s.id));
        let score = 0;

        // High priority: has dropped spots
        for (const id of candidates) {
          if (!regionSpotIds.has(id)) continue;
          const reason = dropReasons.get(id);
          if (reason === 'overBudget' || reason === 'noRoom' || reason === 'categoryDup') {
            score += 100; break;
          }
        }
        // Medium priority: over budget on any day
        const range = regionDayRanges[ri];
        for (let d = range.start; d < range.end; d++) {
          if (dayMinutes(allDaySlots[d], regions[ri].lodging) > DAY_BUDGET) {
            score += 50; break;
          }
        }
        // Low priority: congestion (total spots / allocated days)
        const spotsInDays = allDaySlots.slice(range.start, range.end)
          .reduce((sum, ds) => sum + ds.length, 0);
        score += spotsInDays / dayAllocs[ri];

        if (score > bestRecipientScore) {
          bestRecipientScore = score;
          bestRecipient = ri;
        }
      }
      if (bestRecipient < 0) break;
      recipientIdx = bestRecipient;

      // Transfer one day from donor to recipient
      dayAllocs[donorIdx]--;
      dayAllocs[recipientIdx]++;

      // Re-plan both affected regions
      // First, remove old candidates from these regions
      const affectedRegionSpotIds = new Set([
        ...regions[donorIdx].spots.map((s) => s.id),
        ...regions[recipientIdx].spots.map((s) => s.id),
      ]);
      for (let ci = candidates.length - 1; ci >= 0; ci--) {
        if (affectedRegionSpotIds.has(candidates[ci])) {
          dropReasons.delete(candidates[ci]);
          candidates.splice(ci, 1);
        }
      }

      // Rebuild allDaySlots and regionAssumptions
      allDaySlots.length = 0;
      regionAssumptions.length = 0;
      let newOffset = 0;
      for (let ri = 0; ri < regions.length; ri++) {
        const region = regions[ri];
        const allocDays = dayAllocs[ri];
        // BUG A1: Convert global dayIndex to region-local for re-plan
        const localC: TripConstraints = {
          ...constraints,
          mustVisit: constraints.mustVisit.map((mv) => {
            if (mv.dayIndex === undefined) return mv;
            const ld = mv.dayIndex - newOffset;
            if (ld >= 0 && ld < allocDays) return { ...mv, dayIndex: ld };
            return { ...mv, dayIndex: undefined };
          }),
        };
        const result = planRegionDays(
          region.spots, allocDays, localC,
          region.lodging, startDate, newOffset, dayStartFor,
        );
        for (const id of result.candidates) {
          if (!candidates.includes(id)) candidates.push(id);
        }
        for (const [id, reason] of result.dropReasons) {
          if (!dropReasons.has(id)) dropReasons.set(id, reason);
        }
        for (const ds of result.daySlots) allDaySlots.push(ds);
        regionAssumptions.push({
          spotIds: region.spots.map((s) => s.id),
          days: allocDays,
          transport: region.transport,
          lodgingSpotId: region.lodging?.id,
        });
        newOffset += allocDays;
      }
      while (allDaySlots.length < numDays) allDaySlots.push([]);
    }
  }

  // ── CAPACITY RESCUE ─────────────────────────────────────────────────
  // Clustering can leave one geographic day full while another still has
  // ample time. Reinsert simple, hours-less capacity drops into the best
  // feasible position within their region. This intentionally runs before
  // the final time/reservation guards so every rescued route is revalidated.
  {
    const rescueRanges: { start: number; end: number; spotIds: Set<string>; anchor?: Spot }[] = [];
    let rescueOffset = 0;
    for (let ri = 0; ri < regions.length; ri++) {
      const start = rescueOffset;
      const end = start + dayAllocs[ri];
      rescueRanges.push({
        start,
        end,
        spotIds: new Set(regions[ri].spots.map((spot) => spot.id)),
        anchor: regions[ri].lodging,
      });
      rescueOffset = end;
    }

    for (let candidateIndex = candidates.length - 1; candidateIndex >= 0; candidateIndex--) {
      const spotId = candidates[candidateIndex];
      const reason = dropReasons.get(spotId);
      if (reason !== 'overBudget' && reason !== 'noRoom' && reason !== 'categoryDup') continue;
      const spot = spotMap.get(spotId);
      if (!spot || (spot.openingHours?.length ?? 0) > 0 || typeBasedTimes(spot)) continue;
      const range = rescueRanges.find((entry) => entry.spotIds.has(spotId));
      if (!range) continue;

      let bestDay = -1;
      let bestPosition = -1;
      let bestMinutes = Infinity;
      for (let day = range.start; day < range.end; day++) {
        const current = allDaySlots[day];
        const sameCategoryCount = current.filter((entry) => entry.category === spot.category).length;
        if (sameCategoryCount >= MAX_SAME_CATEGORY_PER_DAY) continue;
        for (let position = 0; position <= current.length; position++) {
          const trial = [...current];
          trial.splice(position, 0, spot);
          const minutes = dayMinutes(trial, range.anchor);
          if (minutes <= DAY_BUDGET && minutes < bestMinutes) {
            bestDay = day;
            bestPosition = position;
            bestMinutes = minutes;
          }
        }
      }

      if (bestDay >= 0) {
        allDaySlots[bestDay].splice(bestPosition, 0, spot);
        candidates.splice(candidateIndex, 1);
        dropReasons.delete(spotId);
      }
    }
  }

  // ── Final safety-net pass: drop any spot that arrives after close ────
  // This catches edge cases where rebalancing or cross-region transfer
  // left a spot scheduled too late (e.g., early-closing food markets).
  {
    let slotOffset = 0;
    for (let ri = 0; ri < regions.length; ri++) {
      const anchor = regions[ri].lodging;
      for (let d = 0; d < dayAllocs[ri]; d++) {
        const dayIdx2 = slotOffset + d;
        const dow = startDate
          ? dateToDowOffset(startDate, dayIdx2)
          : undefined;
        // Run fixTimeViolations
        // Build mustVisitMap for safety-net pass
        const safetyMvMap = new Map<string, MustVisit>();
        for (const mv of constraints.mustVisit) safetyMvMap.set(mv.spotId, mv);
        allDaySlots[dayIdx2] = fixTimeViolations(
          allDaySlots[dayIdx2], anchor, candidates, dropReasons, mustIds, dow, dayStartFor(dayIdx2), safetyMvMap,
        );
        // Additional brute-force check: simulate clock and drop any spot
        // arriving past close (catches rare edge cases fixTimeViolations misses)
        const DAY_START_FINAL = dayStartFor(dayIdx2);
        let changed2 = true;
        while (changed2) {
          changed2 = false;
          let clock = DAY_START_FINAL;
          if (anchor && allDaySlots[dayIdx2].length > 0) {
            clock += travelMin(anchor, allDaySlots[dayIdx2][0]);
          }
          for (let i = 0; i < allDaySlots[dayIdx2].length; i++) {
            const spot = allDaySlots[dayIdx2][i];
            if (i > 0) clock += travelMin(allDaySlots[dayIdx2][i - 1], spot);
            // BUG A2: Wait for reserved time
            const mvSafe = safetyMvMap.get(spot.id);
            if (mvSafe?.timeMinutes != null && clock < mvSafe.timeMinutes) {
              clock = mvSafe.timeMinutes;
            }
            // Unified floor (type-based OR real open)
            const floor2 = effectiveOpenMinutes(spot, dow, mvSafe?.timeMinutes);
            if (floor2 !== undefined && clock < floor2) clock = floor2;
            // Opening hours close-time check
            if (spot.openingHours) {
              let entry: typeof spot.openingHours[0] | undefined;
              if (dow != null) entry = spot.openingHours.find((h) => h.day === dow && !h.closed && h.open !== undefined && h.close !== undefined);
              if (!entry) entry = spot.openingHours.find((h) => !h.closed && h.open !== undefined && h.close !== undefined);
              if (entry) {
                if (clock < entry.open!) clock = entry.open!;
                if (clock >= entry.close! || clock + spotDwell(spot) > entry.close!) {
                  if (!mustIds.has(spot.id)) {
                    candidates.push(spot.id);
                    dropReasons.set(spot.id, 'openingHoursConflict');
                    allDaySlots[dayIdx2].splice(i, 1);
                    changed2 = true;
                    break;
                  }
                }
              }
            }
            clock += spotDwell(spot);
          }
        }
      }
      slotOffset += dayAllocs[ri];
    }
  }

  // ── Global day balance pass ───────────────────────────────────────────
  // After all regions assembled and safety net, balance across ALL days.
  // This handles multi-region imbalance where one region has few spots.
  {
    const GLOBAL_BALANCE_ITERS = 50;
    for (let gbi = 0; gbi < GLOBAL_BALANCE_ITERS; gbi++) {
      const allDays = allDaySlots
        .map((ds, i) => ({ i, min: dayMinutes(ds, undefined), count: ds.length }));
      const nonEmpty = allDays.filter((d) => d.count > 0);
      if (nonEmpty.length < 1) break;
      const heaviest = nonEmpty.reduce((a, b) => a.min > b.min ? a : b);
      if (heaviest.count < 2) break;

      // Prefer filling empty days, otherwise balance non-empty
      const emptyDay = allDays.find((d) => d.count === 0);
      let lightest: typeof heaviest;
      if (emptyDay) {
        lightest = emptyDay;
      } else {
        if (nonEmpty.length < 2) break;
        lightest = nonEmpty.reduce((a, b) => a.min < b.min ? a : b);
        if (lightest.min <= 0 || heaviest.min / lightest.min <= 2.0) break;
      }
      if (heaviest.i === lightest.i) break;

      let bestIdx = -1;
      let bestNewRatio = Infinity;
      const targetDow = startDate
        ? dateToDowOffset(startDate, lightest.i)
        : undefined;
      for (let si = 0; si < allDaySlots[heaviest.i].length; si++) {
        const spot = allDaySlots[heaviest.i][si];
        if (mustIds.has(spot.id)) continue; // don't move must-visits across regions
        const targetCategoryCount = allDaySlots[lightest.i]
          .filter((entry) => entry.category === spot.category).length;
        if (targetCategoryCount >= MAX_SAME_CATEGORY_PER_DAY) continue;
        // Check closed day
        if (targetDow !== undefined && isClosedOn(spot, targetDow)) continue;
        // Check opening hours feasibility on target day
        if (spot.openingHours) {
          const hoursEntry = targetDow !== undefined
            ? spot.openingHours.find((h) => h.day === targetDow && !h.closed && h.close !== undefined)
            : spot.openingHours.find((h) => !h.closed && h.close !== undefined);
          if (hoursEntry && hoursEntry.close !== undefined) {
            // Rough feasibility: would arrive too late? (all existing + travel)
            const existingMin = dayMinutes(allDaySlots[lightest.i], undefined);
            const arrivalEst = dayStartFor(lightest.i) + existingMin + travelMin(
              allDaySlots[lightest.i].length > 0
                ? allDaySlots[lightest.i][allDaySlots[lightest.i].length - 1]
                : spot,
              spot,
            );
            if (arrivalEst + spotDwell(spot) > hoursEntry.close!) continue;
          }
        }
        const newTargetMin = dayMinutes([...allDaySlots[lightest.i], spot], undefined);
        if (newTargetMin > DAY_BUDGET) continue;
        const remaining = [...allDaySlots[heaviest.i]];
        remaining.splice(si, 1);
        const newHeaviestMin = dayMinutes(remaining, undefined);
        const hi = Math.max(newHeaviestMin, newTargetMin);
        const lo = Math.min(newHeaviestMin, newTargetMin);
        const ratio = lo > 0 ? hi / lo : 999;
        if (ratio < bestNewRatio) {
          bestNewRatio = ratio;
          bestIdx = si;
        }
      }
      if (bestIdx < 0) break;
      if (bestNewRatio >= heaviest.min / lightest.min) break;
      allDaySlots[lightest.i].push(allDaySlots[heaviest.i].splice(bestIdx, 1)[0]);
    }
  }

  // ── Post-balance safety net: drop any spot that now violates hours ────
  {
    const postBalMvMap = new Map<string, MustVisit>();
    for (const mv of constraints.mustVisit) postBalMvMap.set(mv.spotId, mv);
    let slotOffset2 = 0;
    for (let ri = 0; ri < regions.length; ri++) {
      const anchor = regions[ri].lodging;
      for (let d = 0; d < dayAllocs[ri]; d++) {
        const dayIdx3 = slotOffset2 + d;
        const dow = startDate
          ? dateToDowOffset(startDate, dayIdx3)
          : undefined;
        let changed3 = true;
        while (changed3) {
          changed3 = false;
          let clock = dayStartFor(dayIdx3);
          if (anchor && allDaySlots[dayIdx3].length > 0) {
            clock += travelMin(anchor, allDaySlots[dayIdx3][0]);
          }
          for (let i = 0; i < allDaySlots[dayIdx3].length; i++) {
            const spot = allDaySlots[dayIdx3][i];
            if (i > 0) clock += travelMin(allDaySlots[dayIdx3][i - 1], spot);
            // BUG A2: Wait for reserved time
            const mvPost = postBalMvMap.get(spot.id);
            if (mvPost?.timeMinutes != null && clock < mvPost.timeMinutes) {
              clock = mvPost.timeMinutes;
            }
            // Unified floor (type-based OR real open)
            const floor3 = effectiveOpenMinutes(spot, dow, mvPost?.timeMinutes);
            if (floor3 !== undefined && clock < floor3) clock = floor3;
            // Opening hours close-time check
            if (spot.openingHours) {
              let entry: typeof spot.openingHours[0] | undefined;
              if (dow != null) entry = spot.openingHours.find((h) => h.day === dow && !h.closed && h.open !== undefined && h.close !== undefined);
              if (!entry) entry = spot.openingHours.find((h) => !h.closed && h.open !== undefined && h.close !== undefined);
              if (entry) {
                if (clock < entry.open!) clock = entry.open!;
                if (clock >= entry.close! || clock + spotDwell(spot) > entry.close!) {
                  if (!mustIds.has(spot.id)) {
                    candidates.push(spot.id);
                    dropReasons.set(spot.id, 'openingHoursConflict');
                    allDaySlots[dayIdx3].splice(i, 1);
                    changed3 = true;
                    break;
                  }
                }
              }
            }
            clock += spotDwell(spot);
          }
        }
      }
      slotOffset2 += dayAllocs[ri];
    }
  }

  // ── FINAL GUARD: reserved-time invariant enforcement ─────────────────
  // Belt-and-braces: any MustVisit with timeMinutes/dayIndex that ended up
  // on the WRONG global day or arrives late is demoted to candidates with
  // 'reservationConflict'. This makes silent promise-breaking structurally
  // impossible regardless of upstream logic holes.
  {
    const guardMvMap = new Map<string, MustVisit>();
    for (const mv of constraints.mustVisit) {
      if (mv.timeMinutes != null) guardMvMap.set(mv.spotId, mv);
    }

    // Build flat day list with region-anchors for arrival sim
    const guardAnchors: (Spot | undefined)[] = [];
    {
      let off = 0;
      for (let ri = 0; ri < regions.length; ri++) {
        for (let d = 0; d < dayAllocs[ri]; d++) {
          guardAnchors.push(regions[ri].lodging);
        }
        off += dayAllocs[ri];
      }
      while (guardAnchors.length < allDaySlots.length) guardAnchors.push(undefined);
    }

    for (const [spotId, mv] of guardMvMap) {
      // Find which global day this spot is on
      let foundDay = -1;
      for (let d = 0; d < allDaySlots.length; d++) {
        if (allDaySlots[d].some((s) => s.id === spotId)) { foundDay = d; break; }
      }
      if (foundDay < 0) {
        // Not placed — ensure it's in candidates with reservationConflict
        if (!candidates.includes(spotId)) {
          candidates.push(spotId);
          dropReasons.set(spotId, 'reservationConflict');
        } else {
          // Already a candidate — upgrade reason to reservationConflict
          dropReasons.set(spotId, 'reservationConflict');
        }
        continue;
      }

      let violates = false;

      // Check (a): dayIndex pinning — must be on exactly the pinned global day
      if (mv.dayIndex !== undefined && mv.dayIndex < numDays && foundDay !== mv.dayIndex) {
        violates = true;
      }

      // Check (b): arrival time — simulate clock and verify arrival <= timeMinutes
      if (!violates && mv.timeMinutes != null) {
        const anchor = guardAnchors[foundDay];
        const daySpots = allDaySlots[foundDay];
        const spotIdx = daySpots.findIndex((s) => s.id === spotId);
        if (spotIdx >= 0) {
          const guardDow = startDate
            ? dateToDowOffset(startDate, foundDay)
            : undefined;
          let clock = dayStartFor(foundDay);
          if (anchor && daySpots.length > 0) clock += travelMin(anchor, daySpots[0]);
          for (let i = 0; i < spotIdx; i++) {
            if (i > 0) clock += travelMin(daySpots[i - 1], daySpots[i]);
            // Wait for reserved time of preceding spots
            const prevMv = guardMvMap.get(daySpots[i].id);
            if (prevMv?.timeMinutes != null && clock < prevMv.timeMinutes) clock = prevMv.timeMinutes;
            // Unified floor for preceding spots
            const prevFloor = effectiveOpenMinutes(daySpots[i], guardDow, prevMv?.timeMinutes);
            if (prevFloor !== undefined && clock < prevFloor) clock = prevFloor;
            clock += spotDwell(daySpots[i]);
          }
          // Travel to the target spot
          if (spotIdx > 0) clock += travelMin(daySpots[spotIdx - 1], daySpots[spotIdx]);
          if (clock > mv.timeMinutes + 1) {
            violates = true;
          }
        }
      }

      if (violates) {
        // Remove from its day slot
        const idx = allDaySlots[foundDay].findIndex((s) => s.id === spotId);
        if (idx >= 0) allDaySlots[foundDay].splice(idx, 1);
        if (!candidates.includes(spotId)) candidates.push(spotId);
        dropReasons.set(spotId, 'reservationConflict');
      }
    }
  }

  // ── FINAL GUARD: opening-hours invariant enforcement ─────────────────
  // Belt-and-braces: after ALL assembly/balancing passes, simulate each
  // day's clock and demote any spot whose arrival leaves less than
  // min(dwell, 15) minutes before close. Mirrors the reserved-time guard.
  // Skips reserved spots (already guarded above) and tries to relocate
  // must-visit spots to another day in their region before dropping.
  {
    const ohGuardMvMap = new Map<string, MustVisit>();
    for (const mv of constraints.mustVisit) ohGuardMvMap.set(mv.spotId, mv);

    // Build region day ranges for relocation
    const ohRegionRanges: { start: number; end: number }[] = [];
    {
      let off = 0;
      for (let ri = 0; ri < regions.length; ri++) {
        ohRegionRanges.push({ start: off, end: off + dayAllocs[ri] });
        off += dayAllocs[ri];
      }
    }

    // Build flat anchor list
    const ohAnchors: (Spot | undefined)[] = [];
    {
      for (let ri = 0; ri < regions.length; ri++) {
        for (let d = 0; d < dayAllocs[ri]; d++) {
          ohAnchors.push(regions[ri].lodging);
        }
      }
      while (ohAnchors.length < allDaySlots.length) ohAnchors.push(undefined);
    }

    // Find which region a day belongs to
    const dayToRegion = (dayIdx: number): number => {
      for (let ri = 0; ri < ohRegionRanges.length; ri++) {
        if (dayIdx >= ohRegionRanges[ri].start && dayIdx < ohRegionRanges[ri].end) return ri;
      }
      return 0;
    };

    let ohChanged = true;
    let ohIters = 0;
    while (ohChanged && ohIters < 100) {
      ohChanged = false;
      ohIters++;

      for (let dayIdx = 0; dayIdx < allDaySlots.length; dayIdx++) {
        const anchor = ohAnchors[dayIdx];
        const dow = startDate
          ? dateToDowOffset(startDate, dayIdx)
          : undefined;
        const DAY_START_OH = dayStartFor(dayIdx);
        let clock = DAY_START_OH;
        if (anchor && allDaySlots[dayIdx].length > 0) {
          clock += travelMin(anchor, allDaySlots[dayIdx][0]);
        }

        for (let i = 0; i < allDaySlots[dayIdx].length; i++) {
          const spot = allDaySlots[dayIdx][i];
          if (i > 0) clock += travelMin(allDaySlots[dayIdx][i - 1], spot);

          // Wait for reserved time
          const mvOh = ohGuardMvMap.get(spot.id);
          if (mvOh?.timeMinutes != null && clock < mvOh.timeMinutes) {
            clock = mvOh.timeMinutes;
          }

          // Skip reserved spots (guarded by reserved-time final guard)
          if (mvOh?.timeMinutes != null) {
            clock += spotDwell(spot);
            continue;
          }

          // Unified floor (type-based OR real open)
          const floorOh = effectiveOpenMinutes(spot, dow, undefined);
          if (floorOh !== undefined && clock < floorOh) clock = floorOh;

          // Check opening hours close-time with stricter threshold
          if (spot.openingHours) {
            let entry: typeof spot.openingHours[0] | undefined;
            if (dow != null) entry = spot.openingHours.find(
              (h) => h.day === dow && !h.closed && h.open !== undefined && h.close !== undefined,
            );
            if (!entry) entry = spot.openingHours.find(
              (h) => !h.closed && h.open !== undefined && h.close !== undefined,
            );
            if (entry) {
              if (clock < entry.open!) clock = entry.open!;
              const closeTime = entry.close!;
              const dwell = spotDwell(spot);
              const minUsable = Math.min(dwell, 15);
              // Demote if arrival leaves less than min(dwell, 15) before close
              if (closeTime - clock < minUsable) {
                // Must-visit: try to relocate to another day in same region
                if (mustIds.has(spot.id)) {
                  const regionIdx = dayToRegion(dayIdx);
                  const range = ohRegionRanges[regionIdx];
                  let relocated = false;
                  for (let targetDay = range.start; targetDay < range.end; targetDay++) {
                    if (targetDay === dayIdx) continue;
                    const targetDow = startDate
                      ? dateToDowOffset(startDate, targetDay)
                      : undefined;
                    // Check if spot is closed on target day
                    if (targetDow !== undefined && isClosedOn(spot, targetDow)) continue;
                    // Check opening hours on target day
                    let targetEntry: typeof spot.openingHours[0] | undefined;
                    if (targetDow != null) targetEntry = spot.openingHours.find(
                      (h) => h.day === targetDow && !h.closed && h.open !== undefined && h.close !== undefined,
                    );
                    if (!targetEntry) targetEntry = entry; // fallback to generic
                    // Quick feasibility: can fit if day budget allows
                    const targetAnchor = ohAnchors[targetDay];
                    const targetDayMin = dayMinutes(allDaySlots[targetDay], targetAnchor);
                    if (targetDayMin + dwell + 15 <= DAY_BUDGET) {
                      allDaySlots[dayIdx].splice(i, 1);
                      allDaySlots[targetDay].push(spot);
                      relocated = true;
                      ohChanged = true;
                      break;
                    }
                  }
                  if (relocated) break; // restart day scan
                  // If relocation failed, must-visit stays (cannot silently drop)
                  // but demote with reason so it's reported
                  allDaySlots[dayIdx].splice(i, 1);
                  if (!candidates.includes(spot.id)) candidates.push(spot.id);
                  dropReasons.set(spot.id, 'openingHoursConflict');
                  ohChanged = true;
                  break;
                }
                // Non-must: try to move to another day in region, else drop
                const regionIdx = dayToRegion(dayIdx);
                const range = ohRegionRanges[regionIdx];
                let relocated = false;
                for (let targetDay = range.start; targetDay < range.end; targetDay++) {
                  if (targetDay === dayIdx) continue;
                  const targetDow = startDate
                    ? dateToDowOffset(startDate, targetDay)
                    : undefined;
                  if (targetDow !== undefined && isClosedOn(spot, targetDow)) continue;
                  // Check opening hours feasibility on target day
                  if (spot.openingHours) {
                    let targetEntry2: typeof spot.openingHours[0] | undefined;
                    if (targetDow != null) targetEntry2 = spot.openingHours.find(
                      (h) => h.day === targetDow && !h.closed && h.open !== undefined && h.close !== undefined,
                    );
                    if (!targetEntry2) targetEntry2 = entry;
                    if (targetEntry2) {
                      const targetAnchor = ohAnchors[targetDay];
                      const existingMin = dayMinutes(allDaySlots[targetDay], targetAnchor);
                      if (existingMin + dwell + 15 > DAY_BUDGET) continue;
                    }
                  }
                  const targetAnchor = ohAnchors[targetDay];
                  const targetDayMin = dayMinutes(allDaySlots[targetDay], targetAnchor);
                  if (targetDayMin + dwell + 15 <= DAY_BUDGET) {
                    allDaySlots[dayIdx].splice(i, 1);
                    allDaySlots[targetDay].push(spot);
                    relocated = true;
                    ohChanged = true;
                    break;
                  }
                }
                if (relocated) break; // restart day scan
                // Drop to candidates
                allDaySlots[dayIdx].splice(i, 1);
                if (!candidates.includes(spot.id)) candidates.push(spot.id);
                dropReasons.set(spot.id, 'openingHoursConflict');
                ohChanged = true;
                break;
              }
            }
          }
          clock += spotDwell(spot);
        }
        if (ohChanged) break; // restart full scan
      }
    }
  }

  // ── FINAL EMPTY-DAY REPAIR ───────────────────────────────────────────
  // After all guards/safety-nets may have emptied days, do one more pass
  // to fill empty days from over-loaded days. First tries within same
  // region, then falls back to cross-region transfers.
  {
    const finalMvMap = new Map<string, MustVisit>();
    for (const mv of constraints.mustVisit) finalMvMap.set(mv.spotId, mv);
    const finalAnchors: (Spot | undefined)[] = [];
    const finalDayRegions: number[] = [];
    for (let ri = 0; ri < regions.length; ri++) {
      for (let d = 0; d < dayAllocs[ri]; d++) {
        finalAnchors.push(regions[ri].lodging);
        finalDayRegions.push(ri);
      }
    }
    while (finalAnchors.length < allDaySlots.length) {
      finalAnchors.push(undefined);
      finalDayRegions.push(-1);
    }

    let finalRepairIter = 0;
    const MAX_FINAL_REPAIR = 50;
    while (finalRepairIter < MAX_FINAL_REPAIR) {
      finalRepairIter++;
      // Find an empty day while ANY other day has >=2 spots
      let emptyDayIdx = -1;
      for (let d = 0; d < allDaySlots.length; d++) {
        if (allDaySlots[d].length > 0) continue;
        if (allDaySlots.some((spots, rd) => rd !== d && spots.length >= 2)) {
          emptyDayIdx = d;
          break;
        }
      }
      if (emptyDayIdx < 0) break;

      const targetDow = startDate
        ? dateToDowOffset(startDate, emptyDayIdx)
        : undefined;

      // Try every donor from richest to lightest. A donor can contain only
      // pinned/must/closed spots, so stopping after the first one can leave a
      // repairable empty day behind.
      let moved = false;
      const donorDays = allDaySlots
        .map((spots, day) => ({ day, count: spots.length }))
        .filter((entry) => entry.day !== emptyDayIdx && entry.count >= 2)
        .sort((a, b) => b.count - a.count || a.day - b.day);
      for (const donor of donorDays) {
        for (let si = allDaySlots[donor.day].length - 1; si >= 0; si--) {
          const spot = allDaySlots[donor.day][si];
          // Don't move pinned spots
          const mv = finalMvMap.get(spot.id);
          if (mv?.dayIndex !== undefined && mv.dayIndex === donor.day) continue;
          // An unpinned must-visit may move between days in the same region.
          // Reserved or cross-region must-visits keep their original day.
          if (mustIds.has(spot.id) && (
            mv?.timeMinutes != null
            || finalDayRegions[donor.day] !== finalDayRegions[emptyDayIdx]
          )) continue;
          // Don't move to a day where spot is closed
          if (targetDow !== undefined && isClosedOn(spot, targetDow)) continue;
          const targetAnchor = finalAnchors[emptyDayIdx];
          if (dayMinutes([spot], targetAnchor) > DAY_BUDGET) continue;
          // Check opening hours feasibility on target day
          if (spot.openingHours) {
            const dowEntry = targetDow !== undefined
              ? spot.openingHours.find((h) => h.day === targetDow)
              : undefined;
            if (dowEntry?.closed) continue;
            // Verify the actual arrival (including lodging travel and waiting for
            // open) leaves enough time for the complete visit.
            const ohEntry = (targetDow !== undefined
              ? spot.openingHours.find(
                (h) => h.day === targetDow && !h.closed && h.open !== undefined && h.close !== undefined,
              )
              : undefined) ?? spot.openingHours.find(
              (h) => !h.closed && h.open !== undefined && h.close !== undefined,
            );
            if (ohEntry) {
              const dwell = spotDwell(spot);
              let arrival = dayStartFor(emptyDayIdx);
              if (targetAnchor) arrival += travelMin(targetAnchor, spot);
              arrival = Math.max(arrival, ohEntry.open!);
              if (arrival + dwell > ohEntry.close!) continue;
            }
          }
          allDaySlots[emptyDayIdx].push(allDaySlots[donor.day].splice(si, 1)[0]);
          moved = true;
          break;
        }
        if (moved) break;
      }
      if (!moved) break;
    }
  }

  // ── Build result ───────────────────────────────────────────────────────

  // Nothing may mutate allDaySlots after this block. Late rescue, balancing,
  // or empty-day repair must satisfy the same invariants as the initial plan.
  {
    const invariantMvMap = new Map<string, MustVisit>();
    for (const mv of constraints.mustVisit) invariantMvMap.set(mv.spotId, mv);

    const invariantAnchors: (Spot | undefined)[] = [];
    for (let ri = 0; ri < regions.length; ri++) {
      for (let d = 0; d < dayAllocs[ri]; d++) invariantAnchors.push(regions[ri].lodging);
    }
    while (invariantAnchors.length < allDaySlots.length) invariantAnchors.push(undefined);

    const demote = (spot: Spot, reason: DropReason) => {
      if (!candidates.includes(spot.id)) candidates.push(spot.id);
      dropReasons.set(spot.id, reason);
    };

    for (let dayIdx4 = 0; dayIdx4 < allDaySlots.length; dayIdx4++) {
      const byCategory = new Map<string, Spot[]>();
      for (const spot of allDaySlots[dayIdx4]) {
        const list = byCategory.get(spot.category) ?? [];
        list.push(spot);
        byCategory.set(spot.category, list);
      }
      for (const categorySpots of byCategory.values()) {
        let overflow = categorySpots.length - MAX_SAME_CATEGORY_PER_DAY;
        if (overflow <= 0) continue;
        const removable = categorySpots
          .filter((spot) => !mustIds.has(spot.id))
          .sort((a, b) => priorityRating(a) - priorityRating(b));
        for (const spot of removable) {
          if (overflow <= 0) break;
          const idx = allDaySlots[dayIdx4].findIndex((entry) => entry.id === spot.id);
          if (idx >= 0) {
            allDaySlots[dayIdx4].splice(idx, 1);
            demote(spot, 'categoryDup');
            overflow--;
          }
        }
      }

      const dow = startDate
        ? dateToDowOffset(startDate, dayIdx4)
        : undefined;
      const anchor = invariantAnchors[dayIdx4];
      allDaySlots[dayIdx4] = fixTimeViolations(
        allDaySlots[dayIdx4], anchor, candidates, dropReasons, mustIds,
        dow, dayStartFor(dayIdx4), invariantMvMap,
      );

      let stable = false;
      while (!stable) {
        stable = true;
        let clock = dayStartFor(dayIdx4);
        if (anchor && allDaySlots[dayIdx4].length > 0) {
          clock += travelMin(anchor, allDaySlots[dayIdx4][0]);
        }
        for (let i = 0; i < allDaySlots[dayIdx4].length; i++) {
          const spot = allDaySlots[dayIdx4][i];
          if (i > 0) clock += travelMin(allDaySlots[dayIdx4][i - 1], spot);

          const mv = invariantMvMap.get(spot.id);
          if (mv?.timeMinutes != null && clock < mv.timeMinutes) clock = mv.timeMinutes;
          const floor = effectiveOpenMinutes(spot, dow, mv?.timeMinutes);
          if (floor !== undefined && clock < floor) clock = floor;

          // A user-set reservation time overrides business-hour metadata.
          let hoursConflict = mv?.timeMinutes == null && dow !== undefined && isClosedOn(spot, dow);
          if (mv?.timeMinutes == null && !hoursConflict && spot.openingHours) {
            const entry = (dow !== undefined
              ? spot.openingHours.find(
                (h) => h.day === dow && !h.closed && h.open !== undefined && h.close !== undefined,
              )
              : undefined) ?? spot.openingHours.find(
              (h) => !h.closed && h.open !== undefined && h.close !== undefined,
            );
            if (entry) {
              if (clock < entry.open!) clock = entry.open!;
              hoursConflict = clock + spotDwell(spot) > entry.close!;
            }
          }

          if (hoursConflict) {
            allDaySlots[dayIdx4].splice(i, 1);
            demote(spot, 'openingHoursConflict');
            stable = false;
            break;
          }
          clock += spotDwell(spot);
        }
      }
    }
  }

  // Compute totalMinutes per day using per-region lodging
  // We need to figure out which region each day belongs to
  const days: EngineDayPlan[] = [];
  let dayIdx = 0;
  for (let ri = 0; ri < regions.length; ri++) {
    const anchor = regions[ri].lodging;
    for (let d = 0; d < dayAllocs[ri]; d++) {
      const spots = allDaySlots[dayIdx];
      days.push({
        spotIds: spots.map((s) => s.id),
        totalMinutes: dayMinutes(spots, anchor),
      });
      dayIdx++;
    }
  }
  // Pad remaining empty days
  while (days.length < numDays) {
    days.push({ spotIds: [], totalMinutes: 0 });
  }

  // Deduplicate candidates
  const candidateSet = new Set(candidates);
  const allPlaced = new Set(days.flatMap((d) => d.spotIds));
  for (const id of allPlaced) candidateSet.delete(id);

  // Suggestion: how many more days to fit candidates that are actually
  // blocked by capacity. Fixed conflicts (for example overlapping reserved
  // times) do not become feasible merely by appending another day.
  if (!suggestion) {
    const candidateSpots = [...candidateSet]
      .filter((id) => {
        const reason = dropReasons.get(id) ?? 'noRoom';
        return reason === 'categoryDup'
          || reason === 'overBudget'
          || reason === 'noRoom'
          || reason === 'llmDrop'
          || reason === 'openingHoursConflict';
      })
      .map((id) => spotMap.get(id))
      .filter((s): s is Spot => s != null && s.dwell != null);
    if (candidateSpots.length > 0) {
      let placedCount = 0;
      let placedTravel = 0;
      for (const spots of allDaySlots) {
        if (spots.length === 0) continue;
        placedCount += spots.length;
        placedTravel += dayMinutes(spots)
          - spots.reduce((sum, s) => sum + spotDwell(s), 0);
      }
      const avgTravelPerSpot = placedCount > 0 ? placedTravel / placedCount : 20;
      const totalCandidateTime = candidateSpots.reduce(
        (sum, s) => sum + spotDwell(s) + avgTravelPerSpot,
        0,
      );
      const extraDays = Math.ceil(totalCandidateTime / effectiveBudget);
      if (extraDays >= 1) {
        suggestion = `+${extraDays}d`;
      }
    }
  }

  const finalCandidates = [...candidateSet];

  const assumptions: EngineAssumptions = {
    interRegionFlight: regions.length > 1,
    regions: regionAssumptions,
  };

  // Build dayLodging: per-day lodging anchor aligned with days[].
  const dayLodging: (string | null)[] = [];
  {
    let off = 0;
    for (let ri = 0; ri < regions.length; ri++) {
      const lodgingId = regions[ri].lodging?.id ?? null;
      for (let d = 0; d < dayAllocs[ri]; d++) {
        dayLodging.push(lodgingId);
      }
      off += dayAllocs[ri];
    }
    while (dayLodging.length < numDays) dayLodging.push(null);
  }

  return {
    days,
    candidates: finalCandidates,
    candidateReasons: finalCandidates.map((id) => ({ id, reason: dropReasons.get(id) ?? 'noRoom' })),
    suggestion,
    usedLlm: false,
    assumptions,
    dayLodging,
  };
}
