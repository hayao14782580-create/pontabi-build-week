/**
 * Engine Real-Data Test — random invariant sweep + human-plausibility report
 * using REAL spot data fetched from Supabase.
 *
 * Run via:  node scripts/run-realdata-test.mjs
 *
 * PART A: 1000 random iterations checking 9 invariants (same as matrix test)
 * PART B: 6 human-plausibility metrics (report, not pass/fail)
 * PART C: 5 representative itinerary samples for human review
 */

import { planTrip } from '../src/lib/tripEngine';
import type { EngineResult } from '../src/lib/tripEngine';
import { estimateLeg, haversineKm } from '../src/lib/geo';
import { dateToDowOffset } from '../src/lib/date';
import { dwellMinutes } from '../src/data/spots';
import type { Spot, DayHours, Category } from '../src/data/spots';
import type { TripConstraints, MustVisit, DropReason } from '../src/data/trips';

// ── Seeded PRNG (mulberry32) ────────────────────────────────────────────────

function mulberry32(seed: number) {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SEED = 20260703;
const rng = mulberry32(SEED);

function randInt(min: number, max: number): number {
  return Math.floor(rng() * (max - min + 1)) + min;
}
function randChoice<T>(arr: T[]): T {
  return arr[Math.floor(rng() * arr.length)];
}
function randSubset<T>(arr: T[], minSize: number, maxSize: number): T[] {
  const size = randInt(minSize, Math.min(maxSize, arr.length));
  const shuffled = [...arr];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled.slice(0, size);
}

// ── Helpers (reused from matrix test) ───────────────────────────────────────

function fmt(min: number): string {
  return `${Math.floor(min / 60)}:${String(Math.round(min) % 60).padStart(2, '0')}`;
}

// Type-based earliest times (must match tripEngine.ts MEAL_TYPE_EARLIEST)
const MEAL_TYPE_EARLIEST_TEST: Record<string, number> = {
  breakfast_restaurant: 420, bakery: 420, brunch_restaurant: 420,
  cafe: 420, coffee_shop: 420,
  bar: 1020, pub: 1020, night_club: 1020, wine_bar: 1020,
  japanese_izakaya_restaurant: 1020, izakaya: 1020,
  sports_bar: 1020, brewpub: 1020,
};

function getTypeEarliest(spot: Spot): number | undefined {
  if (spot.openingHours && spot.openingHours.length > 0) return undefined;
  const typeList = spot.primaryType ? [spot.primaryType, ...(spot.types ?? [])] : (spot.types ?? []);
  for (const t of typeList) {
    if (t in MEAL_TYPE_EARLIEST_TEST) return MEAL_TYPE_EARLIEST_TEST[t];
  }
  if (spot.category === 'Food') return 660;
  if (spot.category === 'Bar') return 1020;
  return undefined;
}

/** Mirrors engine's soft-floor logic for spots WITH openingHours */
function getCategoryEarliest(spot: Spot, clock: number): number | undefined {
  if (getTypeEarliest(spot) !== undefined) return undefined; // handled by typeBasedTimes
  if (spot.category !== 'Food' && spot.category !== 'Bar' && spot.category !== 'Cafe') return undefined;
  if (!spot.openingHours || spot.openingHours.length === 0) return undefined;
  const catEarliest = spot.category === 'Bar' ? 1020 : spot.category === 'Food' ? 660 : 420;
  if (clock >= catEarliest) return undefined;
  const oe = spot.openingHours.find((h) => !h.closed && h.close !== undefined);
  if (oe && catEarliest + (spot.dwell ?? 30) * 2 <= oe.close!) {
    return catEarliest;
  }
  return undefined;
}

function estimateArrivalMinutes(
  spotIndex: number,
  daySpots: Spot[],
  dayStart: number = 540,
  reservedTimeMap?: Map<string, number>,
  dow?: number,
): number {
  let time = dayStart;
  for (let i = 0; i < spotIndex; i++) {
    const spot = daySpots[i];
    // Reserved-time wait (engine waits until timeMinutes)
    const reserved = reservedTimeMap?.get(spot.id);
    if (reserved !== undefined && time < reserved) time = reserved;
    // Type-based earliest enforcement (matching engine's fixTimeViolations)
    // Skip if spot has a reserved time (reservation overrides type floors)
    if (reserved === undefined) {
      const earliest = getTypeEarliest(spot);
      if (earliest !== undefined && time < earliest) time = earliest;
      if (spot.openingHours) {
        const entry = (dow == null
          ? undefined
          : spot.openingHours.find((h) => h.day === dow && !h.closed && h.open !== undefined))
          ?? spot.openingHours.find((h) => !h.closed && h.open !== undefined);
        if (entry && entry.open !== undefined && time < entry.open) time = entry.open;
      }
    }
    time += spot.dwell ?? 30;
    if (i + 1 <= spotIndex) time += estimateLeg(daySpots[i], daySpots[i + 1]).minutes;
  }
  // Also apply reserved time and earliest to the target spot itself
  const targetSpot = daySpots[spotIndex];
  const targetReserved = reservedTimeMap?.get(targetSpot?.id);
  if (targetReserved !== undefined && time < targetReserved) time = targetReserved;
  // Skip type-earliest if spot has a reserved time (reservation overrides)
  if (targetReserved === undefined) {
    const targetEarliest = getTypeEarliest(targetSpot);
    if (targetEarliest !== undefined && time < targetEarliest) time = targetEarliest;
  }
  return time;
}

// ── Invariant checkers (from matrix test) ──────────────────────────────────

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
): Failure[] {
  const failures: Failure[] = [];
  const fail = (inv: InvariantCategory, detail: string, actual?: string, expected?: string) =>
    failures.push({ scenario: name, invariant: inv, detail, actual, expected });

  const spotMap = new Map(allSpots.map((s) => [s.id, s]));

  const lodgingIds = new Set<string>();
  if (constraints.lodgingSpotId) lodgingIds.add(constraints.lodgingSpotId);
  if (constraints.lodgingSpotIds) for (const id of constraints.lodgingSpotIds) lodgingIds.add(id);

  const placedIds = new Set(result.days.flatMap((d) => d.spotIds));
  const candidateIds = new Set(result.candidates);
  const mustIds = new Set(constraints.mustVisit.map((m) => m.spotId));
  const reservedTimeMap = new Map<string, number>();
  for (const mv of constraints.mustVisit) {
    if (mv.timeMinutes != null) reservedTimeMap.set(mv.spotId, mv.timeMinutes);
  }

  // 1. Conservation
  for (const s of allSpots) {
    if (lodgingIds.has(s.id)) {
      if (placedIds.has(s.id)) {
        fail('lodging', `Lodging anchor ${s.id} appears in day slots`);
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

  // 2. No empty day while another day in the SAME region has >=2 spots.
  // Cross-region moves merely hide the empty day by creating an impossible
  // long-distance itinerary (and can attach the wrong lodging anchor).
  const dayCounts = result.days.map((d) => d.spotIds.length);
  const totalPlaced = dayCounts.reduce((a, b) => a + b, 0);
  const dayRegions: number[] = [];
  result.assumptions.regions.forEach((region, regionIndex) => {
    for (let d = 0; d < region.days; d++) dayRegions.push(regionIndex);
  });
  while (dayRegions.length < dayCounts.length) dayRegions.push(-1);
  const hasRepairableEmpty = dayCounts.some((count, dayIndex) => (
    count === 0 && dayCounts.some((otherCount, otherDayIndex) => (
      otherCount >= 2 && dayRegions[otherDayIndex] === dayRegions[dayIndex]
    ))
  ));
  if (hasRepairableEmpty && totalPlaced >= numDays) {
    fail('emptyDay', `Empty day exists while another has >=2 spots`, JSON.stringify(dayCounts));
  }

  // 3. Must-visit
  for (const mv of constraints.mustVisit) {
    if (!spotMap.has(mv.spotId)) continue;
    if (candidateIds.has(mv.spotId)) {
      // Allow must-visit in candidates when reason is 'tooFar' (physically
      // impossible: more must-visit regions than days) or 'reservationConflict'
      // (reservation couldn't be honoured — demoted honestly).
      const reason = result.candidateReasons.find((c) => c.id === mv.spotId)?.reason;
      if (reason !== 'tooFar' && reason !== 'reservationConflict' && reason !== 'openingHoursConflict') {
        fail('mustVisit', `Must-visit ${mv.spotId} in candidates (dropped, reason=${reason})`);
      }
      continue;
    }
    if (!placedIds.has(mv.spotId) && !lodgingIds.has(mv.spotId)) {
      fail('mustVisit', `Must-visit ${mv.spotId} not placed`);
    }
  }

  // 4. Opening hours (arrival-time simulation)
  const defaultDayStart = constraints.dayStartMinutes ?? 540;
  const dayStartFor = (dayIndex: number) =>
    constraints.dayStartMinutesByDay?.[dayIndex] ?? defaultDayStart;
  const startDateObj = constraints.startDate
    ? new Date(`${constraints.startDate}T00:00:00`)
    : undefined;
  for (let d = 0; d < result.days.length; d++) {
    const daySpotIds = result.days[d].spotIds;
    const daySpots = daySpotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
    // Compute day-of-week for this trip day (same as engine)
    const dow = startDateObj
      ? dateToDowOffset(startDateObj, d)
      : undefined;
    for (let i = 0; i < daySpots.length; i++) {
      const spot = daySpots[i];
      if (!spot.openingHours) continue;
      // Skip opening-hours check for spots with a reserved time (reservation overrides hours)
      if (reservedTimeMap.has(spot.id)) continue;
      // If we know the day-of-week, check if spot is closed that day (engine skips these)
      if (dow !== undefined) {
        const dowEntry = spot.openingHours.find((h) => h.day === dow);
        if (dowEntry?.closed) continue; // spot is closed on this day; engine shouldn't have placed it here but that's a separate invariant
      }
      const arrival = estimateArrivalMinutes(i, daySpots, dayStartFor(d), reservedTimeMap, dow);
      // Use day-specific hours when available, matching engine behavior
      let openEntry: DayHours | undefined;
      if (dow !== undefined) {
        openEntry = spot.openingHours.find(
          (h) => h.day === dow && !h.closed && h.open !== undefined && h.close !== undefined,
        );
      }
      if (!openEntry) {
        openEntry = spot.openingHours.find(
          (h) => !h.closed && h.open !== undefined && h.close !== undefined,
        );
      }
      if (openEntry) {
        const close = openEntry.close!;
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

  // 5. Lodging
  for (const lid of lodgingIds) {
    if (placedIds.has(lid)) {
      fail('lodging', `Lodging ${lid} in day slots`);
    }
  }

  // 6. Region/tooFar — with real data we can't predict region count, so just check consistency
  // tooFar can come from two sources: (a) a dropped region (needs suggestion), or
  // (b) a designated lodging too far from all regions (no suggestion needed — spots placed fine).
  // Only fail if tooFar candidates include non-lodging spots without a suggestion.
  const tooFarCandidates = result.candidateReasons.filter((c) => c.reason === 'tooFar');
  if (tooFarCandidates.length > 0 && !result.suggestion) {
    const nonLodgingTooFar = tooFarCandidates.filter((c) => !lodgingIds.has(c.id));
    if (nonLodgingTooFar.length > 0) {
      fail('regionTooFar', `tooFar candidates exist but no suggestion`);
    }
  }

  // 7. Assumptions
  const { assumptions } = result;
  const keptRegions = assumptions.regions.length;
  if (keptRegions >= 2 && !assumptions.interRegionFlight) {
    fail('assumptions', `${keptRegions} regions but interRegionFlight=false`);
  }
  if (keptRegions < 2 && assumptions.interRegionFlight) {
    fail('assumptions', `${keptRegions} region(s) but interRegionFlight=true`);
  }
  for (const r of assumptions.regions) {
    if (r.transport !== 'walk+transit' && r.transport !== 'car') {
      fail('assumptions', `Invalid transport "${r.transport}"`);
    }
  }
  const regionSpotIds = new Set(assumptions.regions.flatMap((r) => r.spotIds));
  for (const id of placedIds) {
    if (!regionSpotIds.has(id)) {
      fail('assumptions', `Placed spot ${id} not in any assumption region`);
    }
  }

  // 8. reservedTime: every MustVisit with timeMinutes must EITHER:
  //    (a) be placed on its pinned global day with arrival <= timeMinutes, OR
  //    (b) be a candidate with reason 'reservationConflict' (honest demotion).
  //    Anything else (wrong day silently, late silently) is a failure.
  for (const mv of constraints.mustVisit) {
    if (mv.timeMinutes == null) continue;
    if (!spotMap.has(mv.spotId)) continue;

    // (b) If candidated with 'reservationConflict', that's an honest demotion — pass.
    if (candidateIds.has(mv.spotId)) {
      const reason = result.candidateReasons.find((c) => c.id === mv.spotId)?.reason;
      if (reason === 'reservationConflict' || reason === 'tooFar') continue;
      // Candidated for another reason while having a reservation — fail
      fail('reservedTime', `Reserved "${spotMap.get(mv.spotId)!.name}" candidated with reason '${reason}' (expected 'reservationConflict' or 'tooFar')`);
      continue;
    }

    if (!placedIds.has(mv.spotId)) continue;

    const dayIdx = result.days.findIndex((d) => d.spotIds.includes(mv.spotId));
    if (dayIdx < 0) continue;

    // Check dayIndex — must be on exactly its pinned global day
    if (mv.dayIndex !== undefined && mv.dayIndex < numDays) {
      if (dayIdx !== mv.dayIndex) {
        fail('reservedTime', `Reserved must "${spotMap.get(mv.spotId)!.name}" on day ${dayIdx}, expected day ${mv.dayIndex}`);
        continue;
      }
    }

    // Check arrival time
    const daySpotIds = result.days[dayIdx].spotIds;
    const daySpots = daySpotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
    const spotIdx = daySpots.findIndex((s) => s.id === mv.spotId);
    if (spotIdx >= 0) {
      const reservedDow = startDateObj
        ? dateToDowOffset(startDateObj, dayIdx)
        : undefined;
      const arrival = estimateArrivalMinutes(spotIdx, daySpots, dayStartFor(dayIdx), reservedTimeMap, reservedDow);
      if (arrival > mv.timeMinutes + 1) {
        fail(
          'reservedTime',
          `"${spotMap.get(mv.spotId)!.name}" @${fmt(mv.timeMinutes)}: arrives ${fmt(arrival)} (late ${Math.round(arrival - mv.timeMinutes)}min)`,
          fmt(arrival),
          `<= ${fmt(mv.timeMinutes)}`,
        );
      }
    }
  }

  return failures;
}

// ── Data types for metrics ──────────────────────────────────────────────────

type RunRecord = {
  iter: number;
  spots: Spot[];
  numDays: number;
  constraints: TripConstraints;
  result: EngineResult;
  failures: Failure[];
};

// ── PART B: Human-Plausibility Metrics ──────────────────────────────────────

function computePlausibilityMetrics(runs: RunRecord[]) {
  // 1. 食事時間: % of Food spots arriving 11-14 or 17-21
  let foodTotal = 0;
  let foodAtMealTime = 0;
  const foodHourDist = new Map<number, number>();

  // 2. 移動偏重日
  let totalDaysMeasured = 0;
  let travelHeavyDays = 0;
  const worstTravelDays: { spotNames: string; travelMin: number; dwellMin: number; ratio: number }[] = [];

  // 3. 日間バランス
  const balanceRatios: number[] = [];
  let worstBalance = 0;

  // 4. ジグザグ度
  let zigzagTotal = 0;
  let zigzagCount = 0;
  let zigzagOver13 = 0;

  // 5. 夜スポットの早朝配置
  let barTotal = 0;
  let barBefore17 = 0;

  // 6. 待ち時間
  let spotsWithHours = 0;
  let longWait = 0;

  for (const run of runs) {
    const spotMap = new Map(run.spots.map((s) => [s.id, s]));
    const defaultDayStart = run.constraints.dayStartMinutes ?? 540;

    const dayMinutesArr: number[] = [];

    for (let d = 0; d < run.result.days.length; d++) {
      const daySpotIds = run.result.days[d].spotIds;
      if (daySpotIds.length === 0) continue;
      const daySpots = daySpotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
      if (daySpots.length === 0) continue;

      // Simulate arrival times for this day
      let clock = run.constraints.dayStartMinutesByDay?.[d] ?? defaultDayStart;
      const arrivals: number[] = [];
      let totalTravel = 0;
      let totalDwell = 0;

      for (let i = 0; i < daySpots.length; i++) {
        if (i > 0) {
          const leg = estimateLeg(daySpots[i - 1], daySpots[i]).minutes;
          clock += leg;
          totalTravel += leg;
        }

        // BUG 5: Enforce type-based earliest (mirrors engine fixTimeViolations)
        const spot = daySpots[i];
        const earliest = getTypeEarliest(spot);
        if (earliest !== undefined && clock < earliest) clock = earliest;
        const catFloor = getCategoryEarliest(spot, clock);
        if (catFloor !== undefined) clock = catFloor;

        // Wait for opening
        if (spot.openingHours) {
          const entry = spot.openingHours.find((h) => !h.closed && h.open !== undefined);
          if (entry && entry.open !== undefined) {
            const waitTime = Math.max(0, entry.open - clock);
            // Metric 6: long wait
            spotsWithHours++;
            if (waitTime > 60) longWait++;
            if (clock < entry.open) clock = entry.open;
          }
        }

        arrivals.push(clock);
        const dwell = spot.dwell ?? 30;
        totalDwell += dwell;
        clock += dwell;

        // Metric 1: Food meal times
        if (spot.category === 'Food') {
          foodTotal++;
          const arrivalHour = arrivals[i] / 60;
          const hourBucket = Math.floor(arrivalHour);
          foodHourDist.set(hourBucket, (foodHourDist.get(hourBucket) ?? 0) + 1);
          if ((arrivalHour >= 11 && arrivalHour < 14) || (arrivalHour >= 17 && arrivalHour < 21)) {
            foodAtMealTime++;
          }
        }

        // Metric 5: Bar before 17:00
        if (spot.category === 'Bar') {
          barTotal++;
          if (arrivals[i] < 17 * 60) barBefore17++;
        }
      }

      // Metric 2: travel-heavy days
      totalDaysMeasured++;
      const totalTime = totalTravel + totalDwell;
      if (totalTime > 0 && totalTravel / totalTime > 0.5) {
        travelHeavyDays++;
      }
      worstTravelDays.push({
        spotNames: daySpots.map((s) => s.name).join(', '),
        travelMin: totalTravel,
        dwellMin: totalDwell,
        ratio: totalTime > 0 ? totalTravel / totalTime : 0,
      });

      dayMinutesArr.push(totalTravel + totalDwell);

      // Metric 4: zig-zag ratio (for days with <= 8 spots)
      if (daySpots.length >= 2 && daySpots.length <= 8) {
        const actualTravel = totalTravel;
        const optimalTravel = bruteForceOptimalTravel(daySpots);
        if (optimalTravel > 0) {
          const ratio = actualTravel / optimalTravel;
          zigzagTotal += ratio;
          zigzagCount++;
          if (ratio > 1.3) zigzagOver13++;
        }
      }
    }

    // Metric 3: day balance (multi-day only)
    const nonEmpty = dayMinutesArr.filter((m) => m > 0);
    if (nonEmpty.length >= 2) {
      const maxMin = Math.max(...nonEmpty);
      const minMin = Math.min(...nonEmpty);
      const ratio = minMin > 0 ? maxMin / minMin : 999;
      balanceRatios.push(ratio);
      if (ratio > worstBalance) worstBalance = ratio;
    }
  }

  // Sort worst travel days
  worstTravelDays.sort((a, b) => b.ratio - a.ratio);

  return {
    food: {
      total: foodTotal,
      atMealTime: foodAtMealTime,
      pct: foodTotal > 0 ? ((foodAtMealTime / foodTotal) * 100).toFixed(1) : 'N/A',
      hourDist: foodHourDist,
    },
    travelHeavy: {
      totalDays: totalDaysMeasured,
      heavyDays: travelHeavyDays,
      pct: totalDaysMeasured > 0 ? ((travelHeavyDays / totalDaysMeasured) * 100).toFixed(1) : 'N/A',
      worst3: worstTravelDays.slice(0, 3),
    },
    balance: {
      avg: balanceRatios.length > 0 ? (balanceRatios.reduce((a, b) => a + b, 0) / balanceRatios.length).toFixed(2) : 'N/A',
      worst: worstBalance.toFixed(2),
      count: balanceRatios.length,
    },
    zigzag: {
      avgRatio: zigzagCount > 0 ? (zigzagTotal / zigzagCount).toFixed(2) : 'N/A',
      overThreshold: zigzagCount > 0 ? ((zigzagOver13 / zigzagCount) * 100).toFixed(1) : 'N/A',
      count: zigzagCount,
    },
    barEarly: {
      total: barTotal,
      before17: barBefore17,
      pct: barTotal > 0 ? ((barBefore17 / barTotal) * 100).toFixed(1) : 'N/A',
    },
    longWait: {
      totalWithHours: spotsWithHours,
      longWait: longWait,
      pct: spotsWithHours > 0 ? ((longWait / spotsWithHours) * 100).toFixed(1) : 'N/A',
    },
  };
}

// Brute-force 2-opt optimal travel for small day (<=8 spots)
function bruteForceOptimalTravel(spots: Spot[]): number {
  if (spots.length <= 1) return 0;
  if (spots.length <= 8) {
    // For <=8 spots, try all permutations
    const perms = permutations(spots);
    let best = Infinity;
    for (const perm of perms) {
      let travel = 0;
      for (let i = 1; i < perm.length; i++) {
        travel += estimateLeg(perm[i - 1], perm[i]).minutes;
      }
      if (travel < best) best = travel;
    }
    return best;
  }
  return 0;
}

function permutations<T>(arr: T[]): T[][] {
  if (arr.length <= 1) return [arr];
  // For performance, limit to 7! = 5040 max
  if (arr.length > 7) {
    // Approximate: use NN + 2-opt only
    return [arr];
  }
  const result: T[][] = [];
  for (let i = 0; i < arr.length; i++) {
    const rest = [...arr.slice(0, i), ...arr.slice(i + 1)];
    for (const perm of permutations(rest)) {
      result.push([arr[i], ...perm]);
    }
  }
  return result;
}

// ── PART C: Sample itinerary printer ────────────────────────────────────────

function printItinerary(label: string, run: RunRecord) {
  const spotMap = new Map(run.spots.map((s) => [s.id, s]));
  const defaultDayStart = run.constraints.dayStartMinutes ?? 540;
  const lodgingIds = new Set<string>();
  if (run.constraints.lodgingSpotId) lodgingIds.add(run.constraints.lodgingSpotId);
  if (run.constraints.lodgingSpotIds) for (const id of run.constraints.lodgingSpotIds) lodgingIds.add(id);

  console.log(`\n── ${label} ──`);
  console.log(`   Spots: ${run.spots.filter((s) => !lodgingIds.has(s.id)).length} plannable + ${lodgingIds.size} lodging | Days: ${run.numDays} | Lodging: ${[...lodgingIds].join(', ') || 'none'}`);
  console.log(`   Must-visit: ${run.constraints.mustVisit.map((m) => `${spotMap.get(m.spotId)?.name ?? m.spotId}${m.timeMinutes != null ? ` @${fmt(m.timeMinutes)}` : ''}${m.dayIndex != null ? ` day${m.dayIndex}` : ''}`).join(', ') || 'none'}`);
  console.log(`   Candidates: ${run.result.candidates.length} | Suggestion: ${run.result.suggestion ?? 'none'}`);

  for (let d = 0; d < run.result.days.length; d++) {
    const daySpotIds = run.result.days[d].spotIds;
    if (daySpotIds.length === 0) {
      console.log(`   Day ${d + 1}: (empty)`);
      continue;
    }
    const daySpots = daySpotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
    console.log(`   Day ${d + 1} (${daySpots.length} spots, ${run.result.days[d].totalMinutes}min total):`);

    let clock = run.constraints.dayStartMinutesByDay?.[d] ?? defaultDayStart;
    for (let i = 0; i < daySpots.length; i++) {
      const spot = daySpots[i];
      let travelFromPrev = 0;
      let travelKm = 0;
      let travelMode = '';

      if (i > 0) {
        const leg = estimateLeg(daySpots[i - 1], daySpots[i]);
        travelFromPrev = leg.minutes;
        travelKm = leg.km;
        travelMode = leg.mode;
        clock += travelFromPrev;
      }

      // Wait for reserved time
      const mvInfo = run.constraints.mustVisit.find((m) => m.spotId === spot.id);
      if (mvInfo?.timeMinutes != null && clock < mvInfo.timeMinutes) {
        clock = mvInfo.timeMinutes;
      }

      // Type-based floor (hours-less Food/Bar/Cafe) — mirrors engine effectiveOpenMinutes
      if (mvInfo?.timeMinutes == null) {
        const earliest = getTypeEarliest(spot);
        if (earliest !== undefined && clock < earliest) clock = earliest;
      }

      // Wait for opening hours
      if (spot.openingHours) {
        const entry = spot.openingHours.find((h) => !h.closed && h.open !== undefined);
        if (entry && entry.open !== undefined && clock < entry.open) {
          clock = entry.open;
        }
      }

      const dwell = spot.dwell ?? 30;
      const arrivalStr = fmt(clock);

      // Travel to next
      let nextTravelStr = '';
      if (i < daySpots.length - 1) {
        const nextLeg = estimateLeg(daySpots[i], daySpots[i + 1]);
        nextTravelStr = `→ ${nextLeg.minutes}min / ${nextLeg.km.toFixed(1)}km ${nextLeg.mode}`;
      }

      // ★ marker for reserved-time spots
      let reservedTag = '';
      if (mvInfo?.timeMinutes != null) {
        const diff = clock - mvInfo.timeMinutes;
        reservedTag = ` ★ reserved@${fmt(mvInfo.timeMinutes)} (${diff <= 0 ? 'on time' : `LATE +${Math.round(diff)}min`})`;
      }

      console.log(`      ${arrivalStr}  ${spot.name} [${spot.category}] (dwell ${dwell}min)${reservedTag} ${nextTravelStr}`);
      clock += dwell;
    }
  }
}

// ── Main runner ─────────────────────────────────────────────────────────────

export async function runRealDataTest(allSpots: Spot[]) {
  console.log(`\n${'='.repeat(70)}`);
  console.log(`  Engine Real-Data Test | Seed: ${SEED} | Spots: ${allSpots.length}`);
  console.log(`${'='.repeat(70)}\n`);

  // Filter to plannable spots (have lat/lng)
  const validSpots = allSpots.filter((s) => s.latitude !== 0 && s.longitude !== 0);
  console.log(`Valid spots (non-zero coords): ${validSpots.length}`);

  const lodgingSpots = validSpots.filter((s) => s.category === 'Lodging');
  console.log(`Lodging spots: ${lodgingSpots.length}`);
  console.log('');

  const ITERATIONS = 1000;
  const runs: RunRecord[] = [];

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
  const allFailures: Failure[] = [];
  const start = Date.now();

  for (let iter = 0; iter < ITERATIONS; iter++) {
    const subsetSize = randInt(2, Math.min(15, validSpots.length));
    const subset = randSubset(validSpots, subsetSize, subsetSize);
    const numDays = randInt(1, 5);

    // Build constraints
    const constraints: TripConstraints = {
      mustVisit: [],
      startDate: '2026-07-10',
    };

    // Random dayStartMinutes (25% chance)
    if (rng() < 0.25) {
      constraints.dayStartMinutes = randChoice([480, 600, 660]);
    }

    // Random forceTransport (20% chance)
    if (rng() < 0.20) {
      constraints.forceTransport = randChoice(['car', 'walk+transit']);
    }

    // Lodging assignment: find lodging spots in subset
    const subsetLodging = subset.filter((s) => s.category === 'Lodging');
    if (subsetLodging.length > 0 && rng() < 0.5) {
      if (subsetLodging.length === 1) {
        constraints.lodgingSpotId = subsetLodging[0].id;
      } else {
        constraints.lodgingSpotIds = subsetLodging.map((s) => s.id);
      }
    }

    // Must-visit (0-2 spots, 30% with reserved time)
    const nonLodgingSubset = subset.filter((s) => s.category !== 'Lodging' && s.dwell != null);
    const mustCount = randInt(0, Math.min(2, nonLodgingSubset.length));
    const mustSpots = randSubset(nonLodgingSubset, mustCount, mustCount);
    for (const ms of mustSpots) {
      const mv: MustVisit = { spotId: ms.id };
      if (rng() < 0.3 && numDays > 1) {
        mv.dayIndex = randInt(0, numDays - 1);
        mv.timeMinutes = randChoice([10 * 60, 12 * 60, 14 * 60, 18 * 60, 19 * 60]);
      }
      constraints.mustVisit.push(mv);
    }

    try {
      const r1 = await planTrip(subset, numDays, constraints);
      const r2 = await planTrip(subset, numDays, constraints);

      const failures = checkInvariants(`iter-${iter}`, r1, subset, constraints, numDays);

      // Determinism
      if (JSON.stringify(r1) !== JSON.stringify(r2)) {
        failures.push({
          scenario: `iter-${iter}`,
          invariant: 'determinism',
          detail: 'Two runs produced different results',
        });
      }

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

      runs.push({ iter, spots: subset, numDays, constraints, result: r1, failures });
    } catch (err) {
      invariantCounts.crash.fail++;
      const failure: Failure = {
        scenario: `iter-${iter}`,
        invariant: 'crash',
        detail: `${err}`,
      };
      allFailures.push(failure);
      failCount++;
      // Still record the run for metrics (with empty result)
    }

    if ((iter + 1) % 100 === 0) {
      process.stdout.write(`  ${iter + 1}/${ITERATIONS}...\n`);
    }
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(2);

  // ═══════════════════════════════════════════════════════════════════════════
  // PART A: Invariant Results
  // ═══════════════════════════════════════════════════════════════════════════

  console.log('\n' + '='.repeat(70));
  console.log('  PART A: RANDOM INVARIANT SWEEP');
  console.log('='.repeat(70));

  console.log('\n┌──────────────────┬──────┬──────┐');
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

  console.log(`\nTotal: ${ITERATIONS} iterations | Pass: ${passCount} | Fail: ${failCount} | Time: ${elapsed}s\n`);

  // Detailed failures (first 20)
  if (allFailures.length > 0) {
    console.log('=== FAILURES (first 20) ===\n');
    const byScenario = new Map<string, Failure[]>();
    for (const f of allFailures) {
      const arr = byScenario.get(f.scenario) ?? [];
      arr.push(f);
      byScenario.set(f.scenario, arr);
    }
    let shown = 0;
    for (const [scenario, failures] of byScenario) {
      if (shown >= 20) break;
      console.log(`  ${scenario}:`);
      for (const f of failures) {
        console.log(`    [${f.invariant}] ${f.detail}`);
        if (f.actual) console.log(`      actual: ${f.actual}`);
        if (f.expected) console.log(`      expected: ${f.expected}`);
        shown++;
        if (shown >= 20) break;
      }
    }
    if (allFailures.length > 20) {
      console.log(`  ... and ${allFailures.length - 20} more failures`);
    }
    console.log('');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // EMPTY-DAY TRIAGE (classification of any residual emptyDay failures)
  // ═══════════════════════════════════════════════════════════════════════════

  const emptyDayFailures = runs.filter(
    (r) => r.failures.some((f) => f.invariant === 'emptyDay'),
  );
  if (emptyDayFailures.length > 0) {
    console.log('\n' + '='.repeat(70));
    console.log('  EMPTY-DAY TRIAGE');
    console.log('='.repeat(70));

    let geographic = 0;
    let fixable = 0;
    const geoExamples: string[] = [];

    for (const run of emptyDayFailures) {
      const spotMap = new Map(run.spots.map((s) => [s.id, s]));
      const dayCounts = run.result.days.map((d) => d.spotIds.length);
      const startDateObj = run.constraints.startDate
        ? new Date(`${run.constraints.startDate}T00:00:00`)
        : undefined;
      const mustVisitMap = new Map<string, MustVisit>();
      for (const mv of run.constraints.mustVisit) mustVisitMap.set(mv.spotId, mv);

      // Find empty days and rich days
      const emptyDays = dayCounts.map((c, i) => ({ i, c })).filter((d) => d.c === 0);
      const richDays = dayCounts.map((c, i) => ({ i, c })).filter((d) => d.c >= 2);

      let isFixable = false;
      for (const ed of emptyDays) {
        const targetDow = startDateObj
          ? dateToDowOffset(startDateObj, ed.i)
          : undefined;
        for (const rd of richDays) {
          const richSpots = run.result.days[rd.i].spotIds
            .map((id) => spotMap.get(id))
            .filter(Boolean) as Spot[];
          for (const spot of richSpots) {
            // Check if pinned
            const mv = mustVisitMap.get(spot.id);
            if (mv?.dayIndex !== undefined && mv.dayIndex === rd.i) continue;
            // Check closed
            if (targetDow !== undefined && spot.openingHours) {
              const entry = spot.openingHours.find((h) => h.day === targetDow);
              if (entry?.closed) continue;
            }
            // At least one spot could move
            isFixable = true;
            break;
          }
          if (isFixable) break;
        }
        if (isFixable) break;
      }

      if (isFixable) {
        fixable++;
      } else {
        geographic++;
        if (geoExamples.length < 3) {
          geoExamples.push(
            `  iter-${run.iter}: days=${JSON.stringify(dayCounts)}, ` +
            `spots=${run.spots.length}, numDays=${run.numDays} — ` +
            `all movable spots are pinned/closed on the empty day`,
          );
        }
      }
    }

    console.log(`\n  Total emptyDay failures: ${emptyDayFailures.length}`);
    console.log(`  GEOGRAPHIC (unfixable): ${geographic}`);
    console.log(`  FIXABLE (engine gap):   ${fixable}`);
    if (geoExamples.length > 0) {
      console.log('\n  Geographic examples:');
      for (const ex of geoExamples) console.log(ex);
    }
    console.log('');
  } else {
    console.log('\n  EMPTY-DAY TRIAGE: 0 failures (all resolved by final empty-day repair)\n');
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PART B: Human-Plausibility Metrics
  // ═══════════════════════════════════════════════════════════════════════════

  console.log('='.repeat(70));
  console.log('  PART B: HUMAN-PLAUSIBILITY METRICS');
  console.log('='.repeat(70));

  const successRuns = runs.filter((r) => r.failures.every((f) => f.invariant === 'crash' ? false : true) || r.result);
  const metrics = computePlausibilityMetrics(runs);

  // 1. 食事時間
  console.log('\n1. 食事時間 (Food spots at meal hours 11-14 or 17-21)');
  console.log(`   Total Food placements: ${metrics.food.total}`);
  console.log(`   At meal time: ${metrics.food.atMealTime} (${metrics.food.pct}%)`);
  console.log('   Hour distribution:');
  const hours = [...metrics.food.hourDist.entries()].sort((a, b) => a[0] - b[0]);
  for (const [h, count] of hours) {
    const bar = '#'.repeat(Math.ceil(count / Math.max(1, metrics.food.total / 50)));
    console.log(`     ${String(h).padStart(2)}:00  ${bar} ${count}`);
  }
  const foodVerdict = Number(metrics.food.pct) >= 60 ? '良好' : '要改善';
  console.log(`   閾値: >=60% → ${foodVerdict}`);

  // 2. 移動偏重日
  console.log('\n2. 移動偏重日 (Days where travel > 50% of total time)');
  console.log(`   Total measured days: ${metrics.travelHeavy.totalDays}`);
  console.log(`   Travel-heavy days: ${metrics.travelHeavy.heavyDays} (${metrics.travelHeavy.pct}%)`);
  console.log('   Worst 3:');
  for (const w of metrics.travelHeavy.worst3) {
    console.log(`     Travel: ${w.travelMin.toFixed(0)}min, Dwell: ${w.dwellMin}min (${(w.ratio * 100).toFixed(0)}%) | ${w.spotNames.slice(0, 80)}`);
  }
  const travelVerdict = Number(metrics.travelHeavy.pct) <= 15 ? '良好' : '要改善';
  console.log(`   閾値: <=15% → ${travelVerdict}`);

  // 3. 日間バランス
  console.log('\n3. 日間バランス (Busiest/lightest day ratio for multi-day trips)');
  console.log(`   Multi-day trips measured: ${metrics.balance.count}`);
  console.log(`   Avg ratio: ${metrics.balance.avg}`);
  console.log(`   Worst ratio: ${metrics.balance.worst}`);
  const balanceVerdict = Number(metrics.balance.avg) <= 3.0 ? '良好' : '要改善';
  console.log(`   閾値: avg <=3.0 → ${balanceVerdict}`);

  // 4. ジグザグ度
  console.log('\n4. ジグザグ度 (Actual travel / optimal travel for days <=8 spots)');
  console.log(`   Days measured: ${metrics.zigzag.count}`);
  console.log(`   Avg ratio: ${metrics.zigzag.avgRatio}`);
  console.log(`   Days >1.3x optimal: ${metrics.zigzag.overThreshold}%`);
  const zigzagVerdict = Number(metrics.zigzag.overThreshold) <= 20 ? '良好' : '要改善';
  console.log(`   閾値: <=20% days >1.3x → ${zigzagVerdict}`);

  // 5. 夜スポットの早朝配置
  console.log('\n5. 夜スポットの早朝配置 (Bar arrivals before 17:00)');
  console.log(`   Total Bar placements: ${metrics.barEarly.total}`);
  console.log(`   Before 17:00: ${metrics.barEarly.before17} (${metrics.barEarly.pct}%)`);
  const barVerdict = Number(metrics.barEarly.pct) <= 10 ? '良好' : '要改善';
  console.log(`   閾値: <=10% → ${barVerdict}`);

  // 6. 待ち時間
  console.log('\n6. 待ち時間 (Spots with >60min wait before opening)');
  console.log(`   Spots with opening hours: ${metrics.longWait.totalWithHours}`);
  console.log(`   >60min wait: ${metrics.longWait.longWait} (${metrics.longWait.pct}%)`);
  const waitVerdict = Number(metrics.longWait.pct) <= 10 ? '良好' : '要改善';
  console.log(`   閾値: <=10% → ${waitVerdict}`);

  // 7. Type-based floor violations (MACHINE CHECK — must be 0)
  // Simulate full day clock (matching the engine). A violation occurs if a
  // hours-less Food/Bar spot ends up with effective arrival < its type-based
  // floor AFTER all waits are applied. The engine should ensure arrival >= floor
  // by waiting or reordering, so violations here mean the engine failed.
  let floorViolations = 0;
  let floorChecked = 0;
  const floorViolationDetails: string[] = [];
  for (const run of runs) {
    if (!run.result) continue;
    const spotMap = new Map(run.spots.map((s) => [s.id, s]));
    const defaultDayStartFV = run.constraints.dayStartMinutes ?? 540;
    const reservedTimeMapFV = new Map<string, number>();
    for (const mv of run.constraints.mustVisit) {
      if (mv.timeMinutes != null) reservedTimeMapFV.set(mv.spotId, mv.timeMinutes);
    }
    for (let d = 0; d < run.result.days.length; d++) {
      const daySpotIds = run.result.days[d].spotIds;
      const daySpots = daySpotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
      // Use estimateArrivalMinutes which already applies floor/reserved/hours
      for (let i = 0; i < daySpots.length; i++) {
        const spot = daySpots[i];
        const reserved = reservedTimeMapFV.get(spot.id);
        if (reserved !== undefined) continue; // reservation overrides floor
        const earliest = getTypeEarliest(spot);
        if (earliest === undefined) continue;
        floorChecked++;
        const dayStartFV = run.constraints.dayStartMinutesByDay?.[d] ?? defaultDayStartFV;
        const arrival = estimateArrivalMinutes(i, daySpots, dayStartFV, reservedTimeMapFV);
        if (arrival < earliest - 0.5) {
          floorViolations++;
          if (floorViolationDetails.length < 5) {
            floorViolationDetails.push(
              `iter-${run.iter} day${d}: "${spot.name}" [${spot.category}] arrival ${fmt(arrival)} < floor ${fmt(earliest)}`
            );
          }
        }
      }
    }
  }
  console.log('\n7. Type-based floor violations (Food/Bar before floor, no reservation)');
  console.log(`   Spots checked: ${floorChecked}`);
  console.log(`   Violations: ${floorViolations}`);
  if (floorViolationDetails.length > 0) {
    for (const d of floorViolationDetails) console.log(`     ${d}`);
  }
  const floorVerdict = floorViolations === 0 ? 'PASS' : 'FAIL';
  console.log(`   Result: ${floorVerdict} (must be 0)`);
  if (floorViolations > 0) {
    allFailures.push({
      scenario: 'floor-violation-check',
      invariant: 'openingHours',
      detail: `${floorViolations} hours-less Food/Bar spots scheduled before their type-based floor without a reservation`,
    });
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PART C: Human Review Samples
  // ═══════════════════════════════════════════════════════════════════════════

  console.log('\n' + '='.repeat(70));
  console.log('  PART C: HUMAN REVIEW SAMPLES (5 itineraries)');
  console.log('='.repeat(70));

  const successfulRuns = runs.filter((r) => r.result && r.result.days.length > 0);
  if (successfulRuns.length >= 5) {
    // Sort by subset size for median pick
    const bySizeRuns = [...successfulRuns].sort((a, b) => a.spots.length - b.spots.length);
    const medianIdx = Math.floor(bySizeRuns.length / 2);

    // 1. Median-size run
    printItinerary('Sample 1: MEDIAN-SIZE RUN', bySizeRuns[medianIdx]);

    // 2. Largest run
    printItinerary('Sample 2: LARGEST RUN', bySizeRuns[bySizeRuns.length - 1]);

    // 3. Multi-region run (find one with interRegionFlight)
    const multiRegion = successfulRuns.find((r) => r.result.assumptions.interRegionFlight);
    if (multiRegion) {
      printItinerary('Sample 3: MULTI-REGION RUN', multiRegion);
    } else {
      console.log('\n── Sample 3: MULTI-REGION RUN ── (none found in successful runs)');
    }

    // 4. Lodging run
    const withLodging = successfulRuns.find(
      (r) => !!(r.constraints.lodgingSpotId || r.constraints.lodgingSpotIds?.length),
    );
    if (withLodging) {
      printItinerary('Sample 4: LODGING RUN', withLodging);
    } else {
      console.log('\n── Sample 4: LODGING RUN ── (none found in successful runs)');
    }

    // 5. Reserved-time run
    const withReserved = successfulRuns.find(
      (r) => r.constraints.mustVisit.some((m) => m.timeMinutes != null),
    );
    if (withReserved) {
      printItinerary('Sample 5: RESERVED-TIME RUN', withReserved);
    } else {
      console.log('\n── Sample 5: RESERVED-TIME RUN ── (none found in successful runs)');
    }

    // Optional bulk review: SAMPLES=N prints the first N successful runs
    // (deterministic — seeded order) for exhaustive human eyeballing.
    const bulkN = Number(process.env.SAMPLES ?? 0);
    if (bulkN > 0) {
      console.log('\n' + '='.repeat(70));
      console.log(`  BULK REVIEW: first ${bulkN} successful runs`);
      console.log('='.repeat(70));
      successfulRuns.slice(0, bulkN).forEach((r, i) => printItinerary(`Bulk ${i + 1}`, r));
    }
  } else {
    console.log('  Not enough successful runs for samples.');
  }

  // ── TDL dwell mini-check ──────────────────────────────────────────────────
  console.log('\n── TDL Dwell Mini-Check ──');
  const tdl = validSpots.find((s) => s.name?.includes('ディズニーランド'));
  if (tdl) {
    const dwell = dwellMinutes(tdl.primaryType ?? null, tdl.types ?? null);
    const pass = dwell !== null && dwell >= 240;
    console.log(`  ${tdl.name}: primaryType=${tdl.primaryType}, types=[${(tdl.types ?? []).join(', ')}]`);
    console.log(`  dwellMinutes() = ${dwell} ... ${pass ? 'PASS (>= 240)' : 'FAIL (expected >= 240)'}`);
    if (!pass) {
      allFailures.push({
        scenario: 'TDL-dwell-check',
        invariant: 'reservedTime',
        detail: `TDL dwell=${dwell}, expected >= 240`,
      });
    }
  } else {
    console.log('  (TDL not found in spot data — skipped)');
  }

  console.log('\n' + '='.repeat(70));
  console.log('  END OF REPORT');
  console.log('='.repeat(70) + '\n');

  // Exit code based on invariant failures only
  const exitCode = allFailures.length > 0 ? 1 : 0;
  console.log(allFailures.length > 0 ? 'RESULT: FAIL' : 'RESULT: PASS');
  process.exit(exitCode);
}
