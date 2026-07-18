/**
 * Engine Matrix Test — 100+ deterministic, named scenarios covering the
 * multi-region trip engine (planTrip). Each scenario is a fixed combination of
 * region layout, day count, lodging, must-visit, opening hours, categories,
 * constraints, and edge cases.
 *
 * Run via:  node scripts/run-matrix-test.mjs
 *
 * INVARIANTS checked on EVERY scenario:
 *   1. Conservation: every non-lodging input appears in days OR candidates (not both, not missing).
 *   2. No empty day while another day has >=2 spots.
 *   3. Must-visit spots never in candidates; reserved-time musts on their dayIndex.
 *   4. Opening-hours: arrival-time simulation (0 critical violations).
 *   5. Lodging spots never dropped as noDwell and never in day slots.
 *   6. regions<=days → zero tooFar; regions>days → tooFar only for dropped-region.
 *   7. assumptions.regions covers all placed spots; interRegionFlight correct; transport valid.
 *   8. Determinism: run twice, deep-equal.
 *   9. No crash.
 */

import { planTrip } from '../src/lib/tripEngine';
import type { EngineResult } from '../src/lib/tripEngine';
import { estimateLeg, haversineKm } from '../src/lib/geo';
import type { Spot, DayHours, Category } from '../src/data/spots';
import type { TripConstraints, MustVisit } from '../src/data/trips';

// ── Helpers from stress test (reused) ──────────────────────────────────────

function fmt(min: number): string {
  return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`;
}

function sevenDay(open: number, close: number): DayHours[] {
  return Array.from({ length: 7 }, (_, day) => ({ day, closed: false, open, close }));
}

function closedOnDay(dayNum: number, open: number, close: number): DayHours[] {
  return Array.from({ length: 7 }, (_, day) =>
    day === dayNum ? { day, closed: true } : { day, closed: false, open, close },
  );
}

// ── Spot factory ────────────────────────────────────────────────────────────

const DWELL_BY_CATEGORY: Record<Category, number> = {
  Cafe: 45, Food: 60, Bar: 90, Sight: 60, Temple: 45,
  Nature: 60, Shop: 45, Wellness: 90, Play: 120, Area: 90,
  Lodging: 0, Other: 30,
};

let _sid = 0;
function mkSpot(overrides: Partial<Spot> & { id: string; category: Category }): Spot {
  _sid++;
  return {
    name: overrides.id,
    emoji: '',
    rating: overrides.rating ?? 4.0,
    area: 'TestArea',
    latitude: overrides.latitude ?? 35.68 + (_sid % 10) * 0.005,
    longitude: overrides.longitude ?? 139.75 + (_sid % 10) * 0.005,
    savedFrom: 'link' as const,
    dwell: overrides.dwell !== undefined ? overrides.dwell : DWELL_BY_CATEGORY[overrides.category],
    saveCount: 0,
    userRatingCount: 0,
    ...overrides,
  } as Spot;
}

// ── Region coordinate presets (real JP) ─────────────────────────────────────

const COORDS = {
  tokyo:      { lat: 35.6762, lng: 139.6503 },
  osaka:      { lat: 34.6937, lng: 135.5023 },
  kyoto:      { lat: 35.0116, lng: 135.7681 },
  fukuoka:    { lat: 33.5904, lng: 130.4017 },
  sapporo:    { lat: 43.0618, lng: 141.3545 },
  naha:       { lat: 26.3344, lng: 127.8056 },
  sendai:     { lat: 38.2682, lng: 140.8694 },
  takachiho:  { lat: 32.7133, lng: 131.3053 },
};

function spotsInRegion(
  regionKey: string,
  baseLat: number,
  baseLng: number,
  count: number,
  prefix: string,
  categories?: Category[],
): Spot[] {
  const cats: Category[] = categories ?? ['Sight', 'Food', 'Cafe', 'Temple', 'Shop', 'Nature', 'Bar', 'Wellness', 'Play', 'Area'];
  return Array.from({ length: count }, (_, i) =>
    mkSpot({
      id: `${prefix}-${regionKey}-${i}`,
      category: cats[i % cats.length],
      latitude: baseLat + (i % 5) * 0.005 - 0.01,
      longitude: baseLng + (Math.floor(i / 5)) * 0.005 - 0.01,
    }),
  );
}

function lodgingSpot(id: string, lat: number, lng: number): Spot {
  return mkSpot({ id, category: 'Lodging', dwell: null, latitude: lat, longitude: lng });
}

// ── Arrival-time simulation (adapted from stress test) ──────────────────────

function estimateArrivalMinutes(
  spotIndex: number,
  daySpots: Spot[],
  dayStart: number = 540,
  reservedTimeMap?: Map<string, number>,
): number {
  let time = dayStart;
  for (let i = 0; i < spotIndex; i++) {
    const spot = daySpots[i];
    // Reserved-time wait (engine waits until timeMinutes)
    const reserved = reservedTimeMap?.get(spot.id);
    if (reserved !== undefined && time < reserved) time = reserved;
    if (spot.openingHours) {
      const entry = spot.openingHours.find((h) => !h.closed && h.open !== undefined);
      if (entry && entry.open !== undefined && time < entry.open) time = entry.open;
    }
    time += spot.dwell ?? 30;
    if (i + 1 <= spotIndex) time += estimateLeg(daySpots[i], daySpots[i + 1]).minutes;
  }
  // Also wait for target spot's reserved time
  const targetReserved = reservedTimeMap?.get(daySpots[spotIndex]?.id);
  if (targetReserved !== undefined && time < targetReserved) time = targetReserved;
  return time;
}

// ── Invariant checkers ──────────────────────────────────────────────────────

type InvariantCategory =
  | 'conservation' | 'emptyDay' | 'mustVisit' | 'openingHours'
  | 'lodging' | 'regionTooFar' | 'assumptions' | 'determinism' | 'crash'
  | 'reservedTime';

type Failure = {
  scenario: string;
  invariant: InvariantCategory;
  detail: string;
  actual?: string;
  expected?: string;
};

function checkInvariants(
  name: string,
  result: EngineResult,
  allSpots: Spot[],
  constraints: TripConstraints,
  numDays: number,
  numRegionsInput: number,
): Failure[] {
  const failures: Failure[] = [];
  const fail = (inv: InvariantCategory, detail: string, actual?: string, expected?: string) =>
    failures.push({ scenario: name, invariant: inv, detail, actual, expected });

  const spotMap = new Map(allSpots.map((s) => [s.id, s]));

  // Collect lodging IDs
  const lodgingIds = new Set<string>();
  if (constraints.lodgingSpotId) lodgingIds.add(constraints.lodgingSpotId);
  if (constraints.lodgingSpotIds) for (const id of constraints.lodgingSpotIds) lodgingIds.add(id);

  // Actual anchors selected by the engine (same-region dedup may demote some)
  const actualAnchorIds = new Set<string>();
  for (const r of result.assumptions.regions) {
    if (r.lodgingSpotId) actualAnchorIds.add(r.lodgingSpotId);
  }

  const placedIds = new Set(result.days.flatMap((d) => d.spotIds));
  const candidateIds = new Set(result.candidates);
  const mustIds = new Set(constraints.mustVisit.map((m) => m.spotId));

  // 1. Conservation
  for (const s of allSpots) {
    if (actualAnchorIds.has(s.id)) {
      // Actual anchors should NOT appear in day slots
      if (placedIds.has(s.id)) {
        fail('lodging', `Lodging anchor ${s.id} appears in day slots`);
      }
      continue;
    }
    if (lodgingIds.has(s.id) && !actualAnchorIds.has(s.id)) {
      // When regions is empty (early return, e.g. only-lodging input), the lodging
      // is the intended anchor even though it's not tracked in assumptions.regions.
      if (actualAnchorIds.size === 0) continue;
      // Demoted lodging (same-region dedup): should be in days OR candidates
      const inPlaced = placedIds.has(s.id);
      const inCandidates = candidateIds.has(s.id);
      if (!inPlaced && !inCandidates) {
        fail('conservation', `Demoted lodging ${s.id} missing from both days and candidates`);
      }
      continue;
    }
    const inPlaced = placedIds.has(s.id);
    const inCandidates = candidateIds.has(s.id);
    if (!inPlaced && !inCandidates) {
      fail('conservation', `Spot ${s.id} missing from both days and candidates`);
    }
    if (inPlaced && inCandidates) {
      fail('conservation', `Spot ${s.id} in BOTH days and candidates`);
    }
  }

  // 2. No empty day while another has >=2
  const dayCounts = result.days.map((d) => d.spotIds.length);
  const hasEmpty = dayCounts.some((c) => c === 0);
  const hasTwo = dayCounts.some((c) => c >= 2);
  if (hasEmpty && hasTwo) {
    // Only fail if there are plannable (non-lodging, has-dwell) spots placed
    const totalPlaced = dayCounts.reduce((a, b) => a + b, 0);
    if (totalPlaced >= 2) {
      fail('emptyDay', `Empty day exists while another has >=2 spots`, JSON.stringify(dayCounts));
    }
  }

  // 3. Must-visit
  for (const mv of constraints.mustVisit) {
    if (!spotMap.has(mv.spotId)) continue; // not in input
    if (candidateIds.has(mv.spotId)) {
      // Allow 'reservationConflict' (honest demotion) and 'tooFar'
      const reason = result.candidateReasons.find((c) => c.id === mv.spotId)?.reason;
      if (reason !== 'reservationConflict' && reason !== 'tooFar') {
        fail('mustVisit', `Must-visit ${mv.spotId} in candidates (dropped, reason=${reason})`);
      }
      continue;
    }
    if (!placedIds.has(mv.spotId)) {
      // Could be a lodging
      if (!lodgingIds.has(mv.spotId)) {
        fail('mustVisit', `Must-visit ${mv.spotId} not placed`);
      }
    }
  }

  // 3b. reservedTime: every MustVisit with timeMinutes must EITHER:
  //   (a) be placed on its pinned global day with arrival <= timeMinutes, OR
  //   (b) be a candidate with reason 'reservationConflict' or 'tooFar' (honest demotion).
  //   Anything else (wrong day silently, late silently) is a failure.
  const defaultDayStart = constraints.dayStartMinutes ?? 540;
  const dayStartFor = (dayIndex: number) =>
    constraints.dayStartMinutesByDay?.[dayIndex] ?? defaultDayStart;
  const reservedTimeMap = new Map<string, number>();
  for (const mv of constraints.mustVisit) {
    if (mv.timeMinutes != null) reservedTimeMap.set(mv.spotId, mv.timeMinutes);
  }
  for (const mv of constraints.mustVisit) {
    if (mv.timeMinutes == null) continue;
    if (!spotMap.has(mv.spotId)) continue;

    // (b) If candidated with 'reservationConflict' or 'tooFar', that's honest — pass.
    if (candidateIds.has(mv.spotId)) {
      const reason = result.candidateReasons.find((c) => c.id === mv.spotId)?.reason;
      if (reason === 'reservationConflict' || reason === 'tooFar') continue;
      fail('reservedTime', `Reserved "${spotMap.get(mv.spotId)!.name}" candidated with reason '${reason}' (expected 'reservationConflict' or 'tooFar')`);
      continue;
    }

    if (!placedIds.has(mv.spotId)) continue;

    // (a) Check dayIndex placement (global)
    if (mv.dayIndex !== undefined && mv.dayIndex < numDays && placedIds.has(mv.spotId)) {
      if (!result.days[mv.dayIndex].spotIds.includes(mv.spotId)) {
        const actualDay = result.days.findIndex((d) => d.spotIds.includes(mv.spotId));
        fail('reservedTime', `Reserved must "${spotMap.get(mv.spotId)!.name}" should be on day ${mv.dayIndex} but is on day ${actualDay}`);
        continue;
      }
    }

    // Check arrival time == timeMinutes (arrival <= timeMinutes, start at timeMinutes)
    if (placedIds.has(mv.spotId)) {
      const dayIdx = result.days.findIndex((d) => d.spotIds.includes(mv.spotId));
      if (dayIdx >= 0) {
        const daySpotIds = result.days[dayIdx].spotIds;
        const daySpots = daySpotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
        const spotIdx = daySpots.findIndex((s) => s.id === mv.spotId);
        if (spotIdx >= 0) {
          const arrival = estimateArrivalMinutes(spotIdx, daySpots, dayStartFor(dayIdx), reservedTimeMap);
          // Arrival should be <= timeMinutes (engine waits). Allow 1 min tolerance.
          if (arrival > mv.timeMinutes + 1) {
            fail(
              'reservedTime',
              `Reserved "${spotMap.get(mv.spotId)!.name}" @${fmt(mv.timeMinutes)}: arrives ${fmt(arrival)} (late by ${Math.round(arrival - mv.timeMinutes)}min)`,
              fmt(arrival),
              `<= ${fmt(mv.timeMinutes)}`,
            );
          }
        }
      }
    }
  }

  // 4. Opening hours (arrival-time simulation)
  for (let d = 0; d < result.days.length; d++) {
    const daySpotIds = result.days[d].spotIds;
    const daySpots = daySpotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
    for (let i = 0; i < daySpots.length; i++) {
      const spot = daySpots[i];
      if (!spot.openingHours) continue;
      // Skip opening-hours check for spots with a reserved time (reservation overrides hours)
      if (reservedTimeMap.has(spot.id)) continue;
      const arrival = estimateArrivalMinutes(i, daySpots, dayStartFor(d), reservedTimeMap);
      const openEntries = spot.openingHours.filter(
        (h) => !h.closed && h.open !== undefined && h.close !== undefined,
      );
      if (openEntries.length > 0) {
        const close = openEntries[0].close!;
        if (arrival >= close) {
          fail(
            'openingHours',
            `"${spot.name}" day ${d}: arrive ~${fmt(arrival)} but closes ${fmt(close)}`,
            fmt(arrival),
            `before ${fmt(close)}`,
          );
        }
      }
    }
  }

  // 5. Lodging: actual anchors never in day slots. Demoted lodgings may be.
  for (const lid of actualAnchorIds) {
    if (placedIds.has(lid)) {
      fail('lodging', `Lodging anchor ${lid} in day slots`);
    }
  }

  // 6. Region/tooFar
  // tooFar can come from (a) dropped regions (non-lodging spots) or (b) designated
  // lodgings too far from all regions. Only non-lodging tooFar implies region drop.
  const tooFarCandidates = result.candidateReasons.filter((c) => c.reason === 'tooFar');
  const nonLodgingTooFar = tooFarCandidates.filter((c) => !lodgingIds.has(c.id));
  if (numRegionsInput <= numDays) {
    // All regions should fit — no non-lodging tooFar
    if (nonLodgingTooFar.length > 0) {
      fail('regionTooFar', `${nonLodgingTooFar.length} non-lodging tooFar candidates but regions(${numRegionsInput}) <= days(${numDays})`);
    }
  }
  if (numRegionsInput > numDays && nonLodgingTooFar.length > 0) {
    // tooFar candidates should exist — this is expected. Verify suggestion present.
    if (!result.suggestion) {
      fail('regionTooFar', `regions(${numRegionsInput}) > days(${numDays}) but no suggestion`);
    }
  }

  // 7. Assumptions
  const { assumptions } = result;
  // interRegionFlight should be true when kept regions >= 2
  // Count kept regions from assumptions
  const keptRegions = assumptions.regions.length;
  if (keptRegions >= 2 && !assumptions.interRegionFlight) {
    fail('assumptions', `${keptRegions} regions but interRegionFlight=false`);
  }
  if (keptRegions < 2 && assumptions.interRegionFlight) {
    fail('assumptions', `${keptRegions} region(s) but interRegionFlight=true`);
  }
  // Transport values valid
  for (const r of assumptions.regions) {
    if (r.transport !== 'walk+transit' && r.transport !== 'car') {
      fail('assumptions', `Invalid transport "${r.transport}"`);
    }
  }
  // All placed spots should be covered by assumptions.regions
  const regionSpotIds = new Set(assumptions.regions.flatMap((r) => r.spotIds));
  for (const id of placedIds) {
    if (!regionSpotIds.has(id)) {
      fail('assumptions', `Placed spot ${id} not in any assumption region`);
    }
  }

  // dayLodging alignment: length == effective numDays (engine clamps), values must be actual anchors or null.
  if ((result as any).dayLodging) {
    const dl = (result as any).dayLodging as (string | null)[];
    const effectiveNumDays = result.days.length;
    if (dl.length !== effectiveNumDays) {
      fail('lodging', `dayLodging length ${dl.length} != days.length ${effectiveNumDays}`);
    }
    // Build region day ranges from assumptions to verify alignment
    let rOff = 0;
    for (const r of assumptions.regions) {
      for (let d = 0; d < r.days; d++) {
        const dayIdx = rOff + d;
        if (dayIdx < dl.length) {
          const expected = r.lodgingSpotId ?? null;
          if (dl[dayIdx] !== expected) {
            fail('lodging', `dayLodging[${dayIdx}]=${dl[dayIdx]} but region anchor=${expected}`);
          }
        }
      }
      rOff += r.days;
    }
  }

  return failures;
}

// ── Scenario definition type ────────────────────────────────────────────────

type MatrixScenario = {
  name: string;
  spots: Spot[];
  numDays: number;
  constraints: TripConstraints;
  /** How many distinct geographic regions the input spots form (for invariant 6) */
  expectedRegionCount: number;
};

// ── Scenario builders ───────────────────────────────────────────────────────

const scenarios: MatrixScenario[] = [];

function addScenario(s: MatrixScenario) {
  scenarios.push(s);
}

// Helper: build scenarios from region × day combinations
function buildRegionDayMatrix() {
  const regionConfigs: { name: string; regions: { key: string; lat: number; lng: number }[] }[] = [
    { name: '1reg-tokyo', regions: [{ key: 'tokyo', ...COORDS.tokyo }] },
    { name: '2reg-tokyo-osaka', regions: [{ key: 'tokyo', ...COORDS.tokyo }, { key: 'osaka', ...COORDS.osaka }] },
    { name: '3reg-tok-osa-fuk', regions: [{ key: 'tokyo', ...COORDS.tokyo }, { key: 'osaka', ...COORDS.osaka }, { key: 'fukuoka', ...COORDS.fukuoka }] },
    { name: '4reg-tok-osa-sap-nah', regions: [{ key: 'tokyo', ...COORDS.tokyo }, { key: 'osaka', ...COORDS.osaka }, { key: 'sapporo', ...COORDS.sapporo }, { key: 'naha', ...COORDS.naha }] },
  ];
  const dayCounts = [1, 2, 3, 5, 7];

  for (const rc of regionConfigs) {
    for (const numDays of dayCounts) {
      const spots: Spot[] = [];
      for (const r of rc.regions) {
        spots.push(...spotsInRegion(r.key, r.lat, r.lng, 4, `rd-${rc.name}-d${numDays}`));
      }
      addScenario({
        name: `RegionDay/${rc.name}/days=${numDays}`,
        spots,
        numDays,
        constraints: { mustVisit: [], startDate: '2026-07-10' },
        expectedRegionCount: rc.regions.length,
      });
    }
  }
}

function buildLodgingMatrix() {
  // None
  const baseSpots = () => spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'lodg');
  addScenario({
    name: 'Lodging/none',
    spots: baseSpots(),
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Single lodging
  const s1 = baseSpots();
  const h1 = lodgingSpot('hotel-1', COORDS.tokyo.lat, COORDS.tokyo.lng);
  addScenario({
    name: 'Lodging/single',
    spots: [...s1, h1],
    numDays: 2,
    constraints: { mustVisit: [], lodgingSpotId: 'hotel-1' },
    expectedRegionCount: 1,
  });

  // One per region (2 regions)
  const s2tok = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'lodg-mr');
  const s2osa = spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 4, 'lodg-mr');
  const h2a = lodgingSpot('hotel-tok', COORDS.tokyo.lat, COORDS.tokyo.lng);
  const h2b = lodgingSpot('hotel-osa', COORDS.osaka.lat, COORDS.osaka.lng);
  addScenario({
    name: 'Lodging/one-per-region',
    spots: [...s2tok, ...s2osa, h2a, h2b],
    numDays: 4,
    constraints: { mustVisit: [], lodgingSpotIds: ['hotel-tok', 'hotel-osa'] },
    expectedRegionCount: 2,
  });

  // Lodging-only selection
  const hOnly = lodgingSpot('hotel-only', COORDS.tokyo.lat, COORDS.tokyo.lng);
  addScenario({
    name: 'Lodging/only-lodging',
    spots: [hOnly],
    numDays: 2,
    constraints: { mustVisit: [], lodgingSpotId: 'hotel-only' },
    expectedRegionCount: 0,
  });

  // Lodging + 1 spot
  const s1spot = mkSpot({ id: 'solo-with-hotel', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng });
  const hSolo = lodgingSpot('hotel-solo', COORDS.tokyo.lat + 0.01, COORDS.tokyo.lng);
  addScenario({
    name: 'Lodging/lodging+1spot',
    spots: [s1spot, hSolo],
    numDays: 1,
    constraints: { mustVisit: [], lodgingSpotId: 'hotel-solo' },
    expectedRegionCount: 1,
  });
}

function buildMustVisitMatrix() {
  // None (covered by region/day)
  // 1 normal must-visit
  const s1 = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'mv1');
  addScenario({
    name: 'MustVisit/1-normal',
    spots: s1,
    numDays: 2,
    constraints: { mustVisit: [{ spotId: s1[0].id }] },
    expectedRegionCount: 1,
  });

  // 1 with reserved time on day 1
  const s2 = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'mv2');
  addScenario({
    name: 'MustVisit/reserved-time-day1',
    spots: s2,
    numDays: 2,
    constraints: { mustVisit: [{ spotId: s2[0].id, dayIndex: 1, timeMinutes: 19 * 60 }] },
    expectedRegionCount: 1,
  });

  // Must in smallest region when regions > days
  const sTok = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 6, 'mv3');
  const sOsa = spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 2, 'mv3');
  const sFuk = spotsInRegion('fukuoka', COORDS.fukuoka.lat, COORDS.fukuoka.lng, 2, 'mv3');
  addScenario({
    name: 'MustVisit/must-in-smallest-region-gt-days',
    spots: [...sTok, ...sOsa, ...sFuk],
    numDays: 2,
    constraints: { mustVisit: [{ spotId: sFuk[0].id }] },
    expectedRegionCount: 3,
  });
}

function buildHoursMatrix() {
  // All open
  const sOpen = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'hrs-open');
  sOpen.forEach((s) => { s.openingHours = sevenDay(540, 1320); });
  addScenario({
    name: 'Hours/all-open',
    spots: sOpen,
    numDays: 2,
    constraints: { mustVisit: [], startDate: '2026-07-10' },
    expectedRegionCount: 1,
  });

  // One spot closed on all trip days (Mon-Tue)
  const sClosed = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'hrs-closed');
  // 2026-07-06 is Monday (dow=0), 07-07 is Tuesday (dow=1)
  sClosed[0].openingHours = Array.from({ length: 7 }, (_, day) =>
    (day === 0 || day === 1) ? { day, closed: true } : { day, closed: false, open: 540, close: 1020 },
  );
  sClosed.slice(1).forEach((s) => { s.openingHours = sevenDay(540, 1320); });
  addScenario({
    name: 'Hours/one-closed-on-trip-days',
    spots: sClosed,
    numDays: 2,
    constraints: { mustVisit: [], startDate: '2026-07-06' },
    expectedRegionCount: 1,
  });

  // Narrow window (10:00-11:30)
  const sNarrow = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'hrs-narrow');
  sNarrow.forEach((s) => { s.openingHours = sevenDay(600, 690); s.dwell = 30; });
  addScenario({
    name: 'Hours/narrow-window-10-1130',
    spots: sNarrow,
    numDays: 3,
    constraints: { mustVisit: [], startDate: '2026-07-10' },
    expectedRegionCount: 1,
  });

  // No hours data
  const sNone = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'hrs-none');
  sNone.forEach((s) => { delete s.openingHours; });
  addScenario({
    name: 'Hours/no-data',
    spots: sNone,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Overnight bar (18:00-02:00 = open 1080, close 1560)
  const sBar = [
    mkSpot({ id: 'bar-overnight', category: 'Bar', openingHours: sevenDay(1080, 1560), latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng }),
    mkSpot({ id: 'cafe-morning', category: 'Cafe', openingHours: sevenDay(420, 1020), latitude: COORDS.tokyo.lat + 0.005, longitude: COORDS.tokyo.lng }),
    mkSpot({ id: 'food-lunch', category: 'Food', openingHours: sevenDay(660, 1320), latitude: COORDS.tokyo.lat - 0.005, longitude: COORDS.tokyo.lng }),
  ];
  addScenario({
    name: 'Hours/overnight-bar',
    spots: sBar,
    numDays: 1,
    constraints: { mustVisit: [], startDate: '2026-07-10' },
    expectedRegionCount: 1,
  });
}

function buildCategoryMatrix() {
  // Balanced
  const sBal = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 8, 'cat-bal');
  addScenario({
    name: 'Category/balanced',
    spots: sBal,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // 4+ Food (dup threshold)
  const sFood: Spot[] = [];
  for (let i = 0; i < 6; i++) {
    sFood.push(mkSpot({
      id: `food-dup-${i}`,
      category: 'Food',
      latitude: COORDS.tokyo.lat + i * 0.003,
      longitude: COORDS.tokyo.lng + i * 0.003,
    }));
  }
  sFood.push(mkSpot({ id: 'sight-1', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng }));
  addScenario({
    name: 'Category/6-food-dup',
    spots: sFood,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Full-day spot (dwell>=240)
  const sFull = [
    mkSpot({ id: 'theme-park', category: 'Play', dwell: 300, latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng }),
    mkSpot({ id: 'sight-a', category: 'Sight', latitude: COORDS.tokyo.lat + 0.01, longitude: COORDS.tokyo.lng }),
    mkSpot({ id: 'food-a', category: 'Food', latitude: COORDS.tokyo.lat - 0.01, longitude: COORDS.tokyo.lng }),
  ];
  addScenario({
    name: 'Category/full-day-spot',
    spots: sFull,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // All same category
  const sSame: Spot[] = [];
  for (let i = 0; i < 5; i++) {
    sSame.push(mkSpot({
      id: `all-cafe-${i}`,
      category: 'Cafe',
      latitude: COORDS.tokyo.lat + i * 0.003,
      longitude: COORDS.tokyo.lng,
    }));
  }
  addScenario({
    name: 'Category/all-same-cafe',
    spots: sSame,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });
}

function buildConstraintMatrix() {
  const base = () => spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 6, 'cst');

  // Default constraints
  addScenario({
    name: 'Constraint/default',
    spots: base(),
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // dayStartMinutes = 11:00 (660)
  addScenario({
    name: 'Constraint/dayStart-1100',
    spots: base(),
    numDays: 2,
    constraints: { mustVisit: [], dayStartMinutes: 660 },
    expectedRegionCount: 1,
  });

  // Per-day start times are used by post-creation replanning.
  addScenario({
    name: 'Constraint/per-day-start-times',
    spots: base(),
    numDays: 2,
    constraints: { mustVisit: [], dayStartMinutes: 540, dayStartMinutesByDay: [780, 600] },
    expectedRegionCount: 1,
  });

  // dayEndMinutes = 15:00 (900)
  addScenario({
    name: 'Constraint/dayEnd-1500',
    spots: base(),
    numDays: 2,
    constraints: { mustVisit: [], dayStartMinutes: 540, dayEndMinutes: 900 },
    expectedRegionCount: 1,
  });

  // forceTransport car
  addScenario({
    name: 'Constraint/forceTransport-car',
    spots: base(),
    numDays: 2,
    constraints: { mustVisit: [], forceTransport: 'car' },
    expectedRegionCount: 1,
  });

  // forceTransport walk+transit
  addScenario({
    name: 'Constraint/forceTransport-transit',
    spots: base(),
    numDays: 2,
    constraints: { mustVisit: [], forceTransport: 'walk+transit' },
    expectedRegionCount: 1,
  });
}

function buildEdgeCaseMatrix() {
  // 1 spot 1 day
  addScenario({
    name: 'Edge/1-spot-1-day',
    spots: [mkSpot({ id: 'solo', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng })],
    numDays: 1,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // 2 spots 7 days
  addScenario({
    name: 'Edge/2-spots-7-days',
    spots: [
      mkSpot({ id: 'a', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng }),
      mkSpot({ id: 'b', category: 'Food', latitude: COORDS.tokyo.lat + 0.01, longitude: COORDS.tokyo.lng }),
    ],
    numDays: 7,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // 20 spots 2 days
  const s20 = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 20, 'edge-20');
  addScenario({
    name: 'Edge/20-spots-2-days',
    spots: s20,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // All spots identical coords
  const sIdent: Spot[] = [];
  for (let i = 0; i < 5; i++) {
    sIdent.push(mkSpot({
      id: `ident-${i}`,
      category: ['Sight', 'Food', 'Cafe', 'Temple', 'Shop'][i] as Category,
      latitude: COORDS.tokyo.lat,
      longitude: COORDS.tokyo.lng,
    }));
  }
  addScenario({
    name: 'Edge/identical-coords',
    spots: sIdent,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // tooFar boundary: two spots ~175min apart (should be same region)
  // estimateLeg uses haversine * 1.3 detour. For transit (>1.5km, <=30km): 15 + (km/20)*60
  // 175min → km = (175-15)*20/60 = 53.3 road km → straight = 53.3/1.3 ≈ 41km
  // But 53.3km > 30km so it uses intercity: 25 + (km/60)*60 = 25 + km
  // 175 = 25 + roadKm → roadKm = 150 → straight = 150/1.3 ≈ 115km
  // Let's compute: at ~1 deg lat ≈ 111km
  const straightKmFor175 = 115; // rough
  const degDiff175 = straightKmFor175 / 111;
  addScenario({
    name: 'Edge/tooFar-175min-same-region',
    spots: [
      mkSpot({ id: 'near-a', category: 'Sight', latitude: 35.0, longitude: 135.0 }),
      mkSpot({ id: 'near-b', category: 'Food', latitude: 35.0 + degDiff175 * 0.95, longitude: 135.0 }),
    ],
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // tooFar boundary: two spots ~185min apart (should be 2 regions)
  // 185 = 25 + roadKm → roadKm = 160 → straight = 160/1.3 ≈ 123km
  const straightKmFor185 = 123;
  const degDiff185 = straightKmFor185 / 111;
  addScenario({
    name: 'Edge/tooFar-185min-diff-region',
    spots: [
      mkSpot({ id: 'far-a', category: 'Sight', latitude: 35.0, longitude: 135.0 }),
      mkSpot({ id: 'far-b', category: 'Food', latitude: 35.0 + degDiff185 * 1.1, longitude: 135.0 }),
    ],
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 2,
  });

  // 0 spots
  addScenario({
    name: 'Edge/0-spots',
    spots: [],
    numDays: 3,
    constraints: { mustVisit: [] },
    expectedRegionCount: 0,
  });

  // Huge day count
  addScenario({
    name: 'Edge/1-spot-30-days',
    spots: [mkSpot({ id: 'lonely', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng })],
    numDays: 30,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });
}

// Build additional cross-product scenarios for wider coverage
function buildCrossProductScenarios() {
  // Region × lodging × must-visit combinations
  const regionSets = [
    { name: 'sendai', regions: [{ key: 'sendai', ...COORDS.sendai }] },
    { name: 'kyoto', regions: [{ key: 'kyoto', ...COORDS.kyoto }] },
    { name: 'rural-takachiho', regions: [{ key: 'takachiho', ...COORDS.takachiho }] },
  ];

  for (const rs of regionSets) {
    for (const numDays of [1, 3]) {
      const spots = rs.regions.flatMap((r) =>
        spotsInRegion(r.key, r.lat, r.lng, 5, `xp-${rs.name}-d${numDays}`),
      );

      // With lodging
      const hotel = lodgingSpot(`hotel-${rs.name}`, rs.regions[0].lat, rs.regions[0].lng);
      addScenario({
        name: `Cross/${rs.name}/days=${numDays}/lodging`,
        spots: [...spots, hotel],
        numDays,
        constraints: { mustVisit: [], lodgingSpotId: hotel.id },
        expectedRegionCount: rs.regions.length,
      });

      // With must-visit
      addScenario({
        name: `Cross/${rs.name}/days=${numDays}/must`,
        spots,
        numDays,
        constraints: { mustVisit: [{ spotId: spots[0].id }] },
        expectedRegionCount: rs.regions.length,
      });

      // With hours constraints
      const spotsH = rs.regions.flatMap((r) =>
        spotsInRegion(r.key, r.lat, r.lng, 5, `xp-hrs-${rs.name}-d${numDays}`),
      );
      spotsH.forEach((s, i) => {
        if (i % 3 === 0) s.openingHours = sevenDay(540, 1020);
        else if (i % 3 === 1) s.openingHours = sevenDay(1080, 1440);
      });
      addScenario({
        name: `Cross/${rs.name}/days=${numDays}/mixed-hours`,
        spots: spotsH,
        numDays,
        constraints: { mustVisit: [], startDate: '2026-07-10' },
        expectedRegionCount: rs.regions.length,
      });
    }
  }

  // Multi-region with must-visit + lodging + forceTransport
  const tok = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'xp-full');
  const osa = spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 4, 'xp-full');
  const hTok = lodgingSpot('xp-hotel-tok', COORDS.tokyo.lat, COORDS.tokyo.lng);
  const hOsa = lodgingSpot('xp-hotel-osa', COORDS.osaka.lat, COORDS.osaka.lng);
  addScenario({
    name: 'Cross/2region-full-constraints',
    spots: [...tok, ...osa, hTok, hOsa],
    numDays: 5,
    constraints: {
      mustVisit: [{ spotId: tok[0].id }, { spotId: osa[0].id }],
      lodgingSpotIds: ['xp-hotel-tok', 'xp-hotel-osa'],
      forceTransport: 'car',
      startDate: '2026-07-10',
    },
    expectedRegionCount: 2,
  });

  // Sapporo + Naha (maximally distant regions)
  const sap = spotsInRegion('sapporo', COORDS.sapporo.lat, COORDS.sapporo.lng, 3, 'xp-dist');
  const nah = spotsInRegion('naha', COORDS.naha.lat, COORDS.naha.lng, 3, 'xp-dist');
  addScenario({
    name: 'Cross/sapporo-naha-max-distance',
    spots: [...sap, ...nah],
    numDays: 3,
    constraints: { mustVisit: [] },
    expectedRegionCount: 2,
  });

  // 4 regions, 3 days — must drop one
  const r1 = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 3, 'xp-4r3d');
  const r2 = spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 3, 'xp-4r3d');
  const r3 = spotsInRegion('fukuoka', COORDS.fukuoka.lat, COORDS.fukuoka.lng, 3, 'xp-4r3d');
  const r4 = spotsInRegion('sapporo', COORDS.sapporo.lat, COORDS.sapporo.lng, 3, 'xp-4r3d');
  addScenario({
    name: 'Cross/4regions-3days-drop',
    spots: [...r1, ...r2, ...r3, ...r4],
    numDays: 3,
    constraints: { mustVisit: [] },
    expectedRegionCount: 4,
  });

  // Rural region (Takachiho) — should infer 'car' transport
  const rural = spotsInRegion('takachiho', COORDS.takachiho.lat, COORDS.takachiho.lng, 5, 'xp-rural');
  addScenario({
    name: 'Cross/rural-car-inference',
    spots: rural,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Many spots, few days, with full-day + must-visit combo
  const manySpots = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 15, 'xp-many');
  manySpots[0].dwell = 300; // full-day
  addScenario({
    name: 'Cross/15spots-2days-fullday-must',
    spots: manySpots,
    numDays: 2,
    constraints: { mustVisit: [{ spotId: manySpots[1].id }, { spotId: manySpots[0].id }] },
    expectedRegionCount: 1,
  });

  // Start date on Sunday, spots closed Sunday
  const sunSpots = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'xp-sun');
  sunSpots[0].openingHours = closedOnDay(6, 540, 1020); // closed Sunday
  sunSpots[1].openingHours = closedOnDay(6, 540, 1020); // closed Sunday
  // 2026-07-12 is a Sunday (getDay()=0, dateToDow=6)
  addScenario({
    name: 'Cross/sunday-closed',
    spots: sunSpots,
    numDays: 2,
    constraints: { mustVisit: [], startDate: '2026-07-12' },
    expectedRegionCount: 1,
  });
}

// Build more edge/combo scenarios to reach 100+
function buildExtraScenarios() {
  // dayStart late + narrow hours
  const lateStart = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'extra-late');
  lateStart.forEach((s) => { s.openingHours = sevenDay(600, 900); s.dwell = 30; });
  addScenario({
    name: 'Extra/late-start-narrow-hours',
    spots: lateStart,
    numDays: 2,
    constraints: { mustVisit: [], dayStartMinutes: 780 }, // 13:00 start
    expectedRegionCount: 1,
  });

  // All lodging (no plannable spots besides lodging)
  const allLodging: Spot[] = [];
  for (let i = 0; i < 3; i++) {
    allLodging.push(lodgingSpot(`all-lodg-${i}`, COORDS.tokyo.lat + i * 0.01, COORDS.tokyo.lng));
  }
  addScenario({
    name: 'Extra/all-lodging',
    spots: allLodging,
    numDays: 2,
    constraints: { mustVisit: [], lodgingSpotIds: allLodging.map((s) => s.id) },
    expectedRegionCount: 0,
  });

  // Single must-visit as the only spot
  const onlyMust = mkSpot({ id: 'only-must', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng });
  addScenario({
    name: 'Extra/single-must-only',
    spots: [onlyMust],
    numDays: 1,
    constraints: { mustVisit: [{ spotId: 'only-must' }] },
    expectedRegionCount: 1,
  });

  // Must-visit with time on last day
  const mvLast = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'extra-mvlast');
  addScenario({
    name: 'Extra/must-visit-last-day',
    spots: mvLast,
    numDays: 3,
    constraints: { mustVisit: [{ spotId: mvLast[0].id, dayIndex: 2, timeMinutes: 18 * 60 }] },
    expectedRegionCount: 1,
  });

  // 3 regions 3 days (exact match)
  const ex3r = [
    ...spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 3, 'ex3r'),
    ...spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 3, 'ex3r'),
    ...spotsInRegion('sapporo', COORDS.sapporo.lat, COORDS.sapporo.lng, 3, 'ex3r'),
  ];
  addScenario({
    name: 'Extra/3reg-3days-exact',
    spots: ex3r,
    numDays: 3,
    constraints: { mustVisit: [] },
    expectedRegionCount: 3,
  });

  // Very short dwell spots (5min each)
  const shortDwell: Spot[] = [];
  for (let i = 0; i < 10; i++) {
    shortDwell.push(mkSpot({
      id: `short-${i}`,
      category: 'Shop',
      dwell: 5,
      latitude: COORDS.tokyo.lat + i * 0.002,
      longitude: COORDS.tokyo.lng,
    }));
  }
  addScenario({
    name: 'Extra/short-dwell-10spots',
    spots: shortDwell,
    numDays: 1,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Very long dwell spots (all full-day)
  const longDwell: Spot[] = [];
  for (let i = 0; i < 4; i++) {
    longDwell.push(mkSpot({
      id: `long-${i}`,
      category: 'Play',
      dwell: 300,
      latitude: COORDS.tokyo.lat + i * 0.01,
      longitude: COORDS.tokyo.lng,
    }));
  }
  addScenario({
    name: 'Extra/all-full-day-4spots',
    spots: longDwell,
    numDays: 3,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Mixed: 2 regions, lodging in each, must-visit in each, narrow hours
  const m2tok = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'mix2');
  const m2kyo = spotsInRegion('kyoto', COORDS.kyoto.lat, COORDS.kyoto.lng, 4, 'mix2');
  m2tok.forEach((s) => { s.openingHours = sevenDay(600, 1200); });
  m2kyo.forEach((s) => { s.openingHours = sevenDay(540, 1020); });
  const mhTok = lodgingSpot('mix2-hotel-tok', COORDS.tokyo.lat, COORDS.tokyo.lng);
  const mhKyo = lodgingSpot('mix2-hotel-kyo', COORDS.kyoto.lat, COORDS.kyoto.lng);
  addScenario({
    name: 'Extra/2reg-lodging-must-hours',
    spots: [...m2tok, ...m2kyo, mhTok, mhKyo],
    numDays: 4,
    constraints: {
      mustVisit: [{ spotId: m2tok[0].id }, { spotId: m2kyo[0].id }],
      lodgingSpotIds: ['mix2-hotel-tok', 'mix2-hotel-kyo'],
      startDate: '2026-07-10',
    },
    expectedRegionCount: 2,
  });

  // dayEnd very early (3 hour window)
  const earlyEnd = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 8, 'early-end');
  addScenario({
    name: 'Extra/dayEnd-early-3hr-window',
    spots: earlyEnd,
    numDays: 3,
    constraints: { mustVisit: [], dayStartMinutes: 540, dayEndMinutes: 720 },
    expectedRegionCount: 1,
  });

  // numDays = 0 (should clamp to 1)
  const zDay = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 3, 'zero-day');
  addScenario({
    name: 'Extra/numDays-0-clamp',
    spots: zDay,
    numDays: 0,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Fractional numDays
  addScenario({
    name: 'Extra/numDays-2.7-floor',
    spots: spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'frac-day'),
    numDays: 2.7 as any,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Multiple must-visits, all with dayIndex
  const mmv = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 6, 'mmv');
  addScenario({
    name: 'Extra/multi-must-all-dayIndex',
    spots: mmv,
    numDays: 3,
    constraints: {
      mustVisit: [
        { spotId: mmv[0].id, dayIndex: 0 },
        { spotId: mmv[1].id, dayIndex: 1 },
        { spotId: mmv[2].id, dayIndex: 2 },
      ],
    },
    expectedRegionCount: 1,
  });

  // Lodging + must-visit on same spot (lodging is the must)
  const lmSpots = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 3, 'lm');
  const lmHotel = lodgingSpot('lm-hotel', COORDS.tokyo.lat, COORDS.tokyo.lng);
  addScenario({
    name: 'Extra/lodging-is-must',
    spots: [...lmSpots, lmHotel],
    numDays: 2,
    constraints: { mustVisit: [{ spotId: 'lm-hotel' }], lodgingSpotId: 'lm-hotel' },
    expectedRegionCount: 1,
  });

  // Large 4-region, 7-day trip
  const big4 = [
    ...spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 5, 'big4'),
    ...spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 5, 'big4'),
    ...spotsInRegion('fukuoka', COORDS.fukuoka.lat, COORDS.fukuoka.lng, 5, 'big4'),
    ...spotsInRegion('sapporo', COORDS.sapporo.lat, COORDS.sapporo.lng, 5, 'big4'),
  ];
  addScenario({
    name: 'Extra/4reg-7days-big',
    spots: big4,
    numDays: 7,
    constraints: { mustVisit: [], startDate: '2026-07-10' },
    expectedRegionCount: 4,
  });

  // Sendai only, 5 days
  addScenario({
    name: 'Extra/sendai-5days',
    spots: spotsInRegion('sendai', COORDS.sendai.lat, COORDS.sendai.lng, 8, 'sendai5'),
    numDays: 5,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Naha only, 1 day
  addScenario({
    name: 'Extra/naha-1day',
    spots: spotsInRegion('naha', COORDS.naha.lat, COORDS.naha.lng, 6, 'naha1'),
    numDays: 1,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // 2 regions with forceTransport car
  const ft2 = [
    ...spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 3, 'ft2'),
    ...spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 3, 'ft2'),
  ];
  addScenario({
    name: 'Extra/2reg-forceTransport-car',
    spots: ft2,
    numDays: 4,
    constraints: { mustVisit: [], forceTransport: 'car' },
    expectedRegionCount: 2,
  });

  // Must-visit is a full-day spot
  const mvFull = [
    mkSpot({ id: 'must-fullday', category: 'Play', dwell: 240, latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng }),
    ...spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'mvfull'),
  ];
  addScenario({
    name: 'Extra/must-visit-full-day',
    spots: mvFull,
    numDays: 2,
    constraints: { mustVisit: [{ spotId: 'must-fullday' }] },
    expectedRegionCount: 1,
  });

  // Non-lodging with null dwell (should be noDwell candidate)
  const ndSpots = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 3, 'nd');
  const ndLodg = mkSpot({ id: 'null-dwell-lodg', category: 'Lodging', dwell: null, latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng });
  addScenario({
    name: 'Extra/null-dwell-lodging-not-anchor',
    spots: [...ndSpots, ndLodg],
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // 3 regions, 1 day — drops 2 regions
  const drop2 = [
    ...spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'drop2'),
    ...spotsInRegion('fukuoka', COORDS.fukuoka.lat, COORDS.fukuoka.lng, 2, 'drop2'),
    ...spotsInRegion('sapporo', COORDS.sapporo.lat, COORDS.sapporo.lng, 2, 'drop2'),
  ];
  addScenario({
    name: 'Extra/3reg-1day-drop2',
    spots: drop2,
    numDays: 1,
    constraints: { mustVisit: [] },
    expectedRegionCount: 3,
  });

  // Kyoto + Osaka (close but still may be same region)
  const kyoOsa = [
    ...spotsInRegion('kyoto', COORDS.kyoto.lat, COORDS.kyoto.lng, 4, 'kyo-osa'),
    ...spotsInRegion('osaka', COORDS.osaka.lat, COORDS.osaka.lng, 4, 'kyo-osa'),
  ];
  addScenario({
    name: 'Extra/kyoto-osaka-close-regions',
    spots: kyoOsa,
    numDays: 3,
    constraints: { mustVisit: [] },
    // Kyoto-Osaka might be 1 or 2 regions depending on estimateLeg
    expectedRegionCount: -1, // -1 = don't check region count for tooFar invariant
  });

  // Bar-only trip (all bars)
  const allBars: Spot[] = [];
  for (let i = 0; i < 5; i++) {
    allBars.push(mkSpot({
      id: `bar-only-${i}`,
      category: 'Bar',
      openingHours: sevenDay(1080, 1500),
      latitude: COORDS.tokyo.lat + i * 0.003,
      longitude: COORDS.tokyo.lng,
    }));
  }
  addScenario({
    name: 'Extra/all-bars',
    spots: allBars,
    numDays: 2,
    constraints: { mustVisit: [], startDate: '2026-07-10' },
    expectedRegionCount: 1,
  });

  // Temple-heavy morning trip
  const temples: Spot[] = [];
  for (let i = 0; i < 5; i++) {
    temples.push(mkSpot({
      id: `temple-${i}`,
      category: 'Temple',
      openingHours: sevenDay(360, 1020),
      latitude: COORDS.kyoto.lat + i * 0.003,
      longitude: COORDS.kyoto.lng,
    }));
  }
  addScenario({
    name: 'Extra/temple-heavy-kyoto',
    spots: temples,
    numDays: 2,
    constraints: { mustVisit: [], startDate: '2026-07-10' },
    expectedRegionCount: 1,
  });

  // 2 regions, must-visit in each, different forceTransport
  const dualMust = [
    ...spotsInRegion('sendai', COORDS.sendai.lat, COORDS.sendai.lng, 3, 'dual-must'),
    ...spotsInRegion('naha', COORDS.naha.lat, COORDS.naha.lng, 3, 'dual-must'),
  ];
  addScenario({
    name: 'Extra/2reg-must-each-transit',
    spots: dualMust,
    numDays: 4,
    constraints: {
      mustVisit: [{ spotId: dualMust[0].id }, { spotId: dualMust[3].id }],
      forceTransport: 'walk+transit',
    },
    expectedRegionCount: 2,
  });

  // 12 spots, 1 day — heavy drop
  const heavyDrop = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 12, 'heavy-drop');
  addScenario({
    name: 'Extra/12spots-1day-heavy-drop',
    spots: heavyDrop,
    numDays: 1,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // 3 spots, 5 days — very sparse
  const sparse = [
    mkSpot({ id: 'sparse-a', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng }),
    mkSpot({ id: 'sparse-b', category: 'Food', latitude: COORDS.tokyo.lat + 0.01, longitude: COORDS.tokyo.lng }),
    mkSpot({ id: 'sparse-c', category: 'Cafe', latitude: COORDS.tokyo.lat - 0.01, longitude: COORDS.tokyo.lng }),
  ];
  addScenario({
    name: 'Extra/3spots-5days-sparse',
    spots: sparse,
    numDays: 5,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Mixed categories with Nature + Wellness (underrepresented)
  const mixCats: Spot[] = [];
  const rareCats: Category[] = ['Nature', 'Wellness', 'Area', 'Other'];
  for (let i = 0; i < 8; i++) {
    mixCats.push(mkSpot({
      id: `rare-cat-${i}`,
      category: rareCats[i % rareCats.length],
      latitude: COORDS.tokyo.lat + i * 0.003,
      longitude: COORDS.tokyo.lng,
    }));
  }
  addScenario({
    name: 'Extra/rare-categories',
    spots: mixCats,
    numDays: 2,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // Negative numDays (should clamp)
  addScenario({
    name: 'Extra/numDays-negative',
    spots: [mkSpot({ id: 'neg-day', category: 'Sight', latitude: COORDS.tokyo.lat, longitude: COORDS.tokyo.lng })],
    numDays: -5,
    constraints: { mustVisit: [] },
    expectedRegionCount: 1,
  });

  // CHANGE 3: Two lodgings in same region — exactly one anchors, the other placed as spot
  const sameRegionLodging1 = lodgingSpot('sr-lodge-1', COORDS.tokyo.lat + 0.005, COORDS.tokyo.lng);
  const sameRegionLodging2 = lodgingSpot('sr-lodge-2', COORDS.tokyo.lat + 0.01, COORDS.tokyo.lng + 0.005);
  const srSpots = spotsInRegion('sr', COORDS.tokyo.lat, COORDS.tokyo.lng, 6, 'sr');
  addScenario({
    name: 'Extra/same-region-two-lodgings',
    spots: [...srSpots, sameRegionLodging1, sameRegionLodging2],
    numDays: 3,
    constraints: { mustVisit: [], lodgingSpotIds: ['sr-lodge-1', 'sr-lodge-2'] },
    expectedRegionCount: 1,
  });

  // CHANGE 4: Designated lodging 900km from single-region spot set.
  // Lodging in Kumamoto, spots in Tokyo. Lodging must NOT anchor the region;
  // spots should place normally, lodging appears in candidates with tooFar,
  // and the region has no lodgingSpotId.
  const farLodging = lodgingSpot('far-hotel-kumamoto', 32.80, 130.70); // Kumamoto
  const farSpots = spotsInRegion('tokyo', COORDS.tokyo.lat, COORDS.tokyo.lng, 4, 'far-lodg');
  addScenario({
    name: 'Extra/far-lodging-tooFar',
    spots: [...farSpots, farLodging],
    numDays: 3,
    constraints: { mustVisit: [], lodgingSpotIds: ['far-hotel-kumamoto'] },
    expectedRegionCount: 1,
  });
}

// ── Main runner ─────────────────────────────────────────────────────────────

async function runMatrixTest() {
  // Build all scenarios
  buildRegionDayMatrix();
  buildLodgingMatrix();
  buildMustVisitMatrix();
  buildHoursMatrix();
  buildCategoryMatrix();
  buildConstraintMatrix();
  buildEdgeCaseMatrix();
  buildCrossProductScenarios();
  buildExtraScenarios();

  console.log(`=== Engine Matrix Test: ${scenarios.length} scenarios ===\n`);

  const allFailures: Failure[] = [];
  const invariantCounts: Record<InvariantCategory, { pass: number; fail: number }> = {
    conservation: { pass: 0, fail: 0 },
    emptyDay: { pass: 0, fail: 0 },
    mustVisit: { pass: 0, fail: 0 },
    openingHours: { pass: 0, fail: 0 },
    lodging: { pass: 0, fail: 0 },
    regionTooFar: { pass: 0, fail: 0 },
    assumptions: { pass: 0, fail: 0 },
    determinism: { pass: 0, fail: 0 },
    crash: { pass: 0, fail: 0 },
    reservedTime: { pass: 0, fail: 0 },
  };

  let passCount = 0;
  let failCount = 0;
  let errorCount = 0;
  const start = Date.now();

  for (const sc of scenarios) {
    try {
      // Run twice for determinism check
      const r1 = await planTrip(sc.spots, sc.numDays, sc.constraints);
      const r2 = await planTrip(sc.spots, sc.numDays, sc.constraints);

      // Compute actual region count from assumptions
      const actualRegions = sc.expectedRegionCount === -1
        ? sc.expectedRegionCount
        : sc.expectedRegionCount;

      // Check invariants on first run
      const failures = checkInvariants(
        sc.name, r1, sc.spots, sc.constraints, sc.numDays,
        sc.expectedRegionCount === -1 ? r1.assumptions.regions.length : sc.expectedRegionCount,
      );

      // 8. Determinism
      const r1json = JSON.stringify(r1);
      const r2json = JSON.stringify(r2);
      if (r1json !== r2json) {
        failures.push({
          scenario: sc.name,
          invariant: 'determinism',
          detail: 'Two runs produced different results',
        });
      }

      // Track invariant pass/fail
      const failedInvariants = new Set(failures.map((f) => f.invariant));
      for (const inv of Object.keys(invariantCounts) as InvariantCategory[]) {
        if (inv === 'crash') { invariantCounts[inv].pass++; continue; }
        if (failedInvariants.has(inv)) {
          invariantCounts[inv].fail++;
        } else {
          invariantCounts[inv].pass++;
        }
      }

      if (failures.length === 0) {
        passCount++;
      } else {
        failCount++;
        allFailures.push(...failures);
      }
    } catch (err) {
      errorCount++;
      invariantCounts.crash.fail++;
      allFailures.push({
        scenario: sc.name,
        invariant: 'crash',
        detail: `${err}`,
      });
    }
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(2);

  // ── Summary table ───────────────────────────────────────────────────────
  console.log('┌──────────────────┬──────┬──────┐');
  console.log('│ Invariant        │ Pass │ Fail │');
  console.log('├──────────────────┼──────┼──────┤');
  for (const [inv, counts] of Object.entries(invariantCounts)) {
    const name = inv.padEnd(16);
    const p = String(counts.pass).padStart(4);
    const f = String(counts.fail).padStart(4);
    const marker = counts.fail > 0 ? ' !' : '  ';
    console.log(`│ ${name} │ ${p} │ ${f}${marker}│`);
  }
  console.log('└──────────────────┴──────┴──────┘');

  console.log(`\nTotal: ${scenarios.length} scenarios | Pass: ${passCount} | Fail: ${failCount} | Error: ${errorCount} | Time: ${elapsed}s\n`);

  // ── Detailed failures ─────────────────────────────────────────────────
  if (allFailures.length > 0) {
    console.log('=== FAILURES ===\n');
    // Group by scenario
    const byScenario = new Map<string, Failure[]>();
    for (const f of allFailures) {
      const arr = byScenario.get(f.scenario) ?? [];
      arr.push(f);
      byScenario.set(f.scenario, arr);
    }
    for (const [scenario, failures] of byScenario) {
      console.log(`  ${scenario}:`);
      for (const f of failures) {
        console.log(`    [${f.invariant}] ${f.detail}`);
        if (f.actual) console.log(`      actual: ${f.actual}`);
        if (f.expected) console.log(`      expected: ${f.expected}`);
      }
    }
    console.log('');
  }

  const exitCode = allFailures.length > 0 ? 1 : 0;
  console.log(allFailures.length > 0 ? 'RESULT: FAIL' : 'RESULT: PASS');
  process.exit(exitCode);
}

runMatrixTest().catch((e) => { console.error(e); process.exit(1); });
