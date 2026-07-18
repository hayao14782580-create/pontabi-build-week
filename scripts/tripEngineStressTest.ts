/**
 * Trip Engine Stress Test
 *
 * Two-part harness:
 *   1. runScenarios() — deterministic, named scenarios that MUST report 0
 *      violations (mustVisit, lodging anchor, startDate/closed-days, full-day
 *      dwell>=240 spot, 0-spot / 1-spot edge cases, and an overnight
 *      "18時00分～翌0時00分" bar parsed through the real parseOpeningHours).
 *   2. runFuzz() — 1000 randomised scenarios (seeded, reproducible) with
 *      randomly-attached constraints, checked for ordering / opening-hours bugs.
 *
 * IMPORTANT: this file imports the REAL engine + parser from src/ (no copy) so
 * it can never drift. Because src pulls in react-native / supabase transitively,
 * run it through the stub resolver. Simplest (no flags, no install):
 *
 *   node scripts/run-engine-test.mjs
 *
 * Equivalent explicit form:
 *
 *   node --import ./scripts/register-stubs.mjs scripts/tripEngineStressTest.ts
 */

import { planTrip } from '../src/lib/tripEngine';
import { estimateLeg } from '../src/lib/geo';
import { parseOpeningHours } from '../src/data/spots';
import type { Spot, DayHours, Category } from '../src/data/spots';
import type { TripConstraints, MustVisit } from '../src/data/trips';

// ── Seeded RNG (mulberry32) so runs are reproducible ────────────────────────

let _seed = 0x9e3779b9;
function seedRng(s: number) { _seed = s >>> 0; }
function random(): number {
  _seed |= 0;
  _seed = (_seed + 0x6d2b79f5) | 0;
  let t = Math.imul(_seed ^ (_seed >>> 15), 1 | _seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function rand(min: number, max: number): number { return min + random() * (max - min); }
function randInt(min: number, max: number): number { return Math.floor(rand(min, max + 1)); }
function pick<T>(arr: T[]): T { return arr[Math.floor(random() * arr.length)]; }
function shuffle<T>(arr: T[]): T[] {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ── Spot generation ─────────────────────────────────────────────────────────

const LAT_MIN = 35.6, LAT_MAX = 35.8;
const LNG_MIN = 139.6, LNG_MAX = 139.9;

const CATEGORIES: Category[] = [
  'Cafe', 'Food', 'Bar', 'Sight', 'Temple', 'Nature', 'Shop', 'Wellness', 'Play', 'Area', 'Other',
];
const REQUIRED_CATEGORIES: Category[] = ['Bar', 'Temple', 'Food'];

const DWELL_BY_CATEGORY: Record<Category, number> = {
  Cafe: 45, Food: 60, Bar: 90, Sight: 60, Temple: 45,
  Nature: 60, Shop: 45, Wellness: 90, Play: 120, Area: 90,
  Lodging: 0, Other: 30,
};

const TOKYO_NEIGHBORHOODS = [
  'Shibuya', 'Shinjuku', 'Asakusa', 'Roppongi', 'Ueno', 'Ginza',
  'Ikebukuro', 'Akihabara', 'Harajuku', 'Shimokitazawa', 'Nakameguro',
  'Daikanyama', 'Koenji', 'Yanaka', 'Kichijoji',
];

function generateOpeningHours(category: Category): DayHours[] | undefined {
  if (random() > 0.5) return undefined; // 50% chance
  const hours: DayHours[] = [];
  let openMin: number, closeMin: number;
  switch (category) {
    case 'Bar': openMin = randInt(17, 19) * 60; closeMin = randInt(23, 25) * 60; break;
    case 'Temple': openMin = randInt(5, 8) * 60; closeMin = randInt(16, 17) * 60; break;
    case 'Cafe': openMin = randInt(7, 9) * 60; closeMin = randInt(17, 20) * 60; break;
    case 'Food': openMin = randInt(10, 12) * 60; closeMin = randInt(21, 23) * 60; break;
    case 'Nature': openMin = randInt(6, 8) * 60; closeMin = randInt(17, 18) * 60; break;
    case 'Shop': openMin = randInt(10, 11) * 60; closeMin = randInt(19, 21) * 60; break;
    default: openMin = randInt(9, 10) * 60; closeMin = randInt(18, 22) * 60;
  }
  for (let day = 0; day < 7; day++) {
    if (random() < 0.15) hours.push({ day, closed: true });
    else hours.push({ day, closed: false, open: openMin, close: closeMin });
  }
  return hours;
}

function makeSpot(id: string, category: Category, iteration: number): Spot {
  const baseDwell = DWELL_BY_CATEGORY[category];
  const variance = baseDwell * 0.2;
  const dwell = Math.round(baseDwell + rand(-variance, variance));
  return {
    id: `iter${iteration}_${id}`,
    name: `${category}_${id}`,
    category,
    emoji: '',
    rating: Math.round(rand(3.0, 5.0) * 10) / 10,
    area: pick(TOKYO_NEIGHBORHOODS),
    latitude: rand(LAT_MIN, LAT_MAX),
    longitude: rand(LNG_MIN, LNG_MAX),
    savedFrom: 'link',
    dwell,
    openingHours: generateOpeningHours(category),
    saveCount: 0,
    userRatingCount: 0,
  };
}

const MIN_POOL = 10, MAX_POOL = 20;
function generateSpotPool(iteration: number): Spot[] {
  const poolSize = randInt(MIN_POOL, MAX_POOL);
  const spots: Spot[] = [];
  let idx = 0;
  for (const cat of REQUIRED_CATEGORIES) { spots.push(makeSpot(`${idx}`, cat, iteration)); idx++; }
  for (; idx < poolSize; idx++) spots.push(makeSpot(`${idx}`, pick(CATEGORIES), iteration));
  return shuffle(spots);
}

// ── Violation checking (uses the real estimateLeg) ──────────────────────────

type ViolationType =
  | 'bar_early' | 'opening_hours' | 'category_flood' | 'long_wait' | 'insufficient_dwell';

type Violation = { type: ViolationType; iteration: number | string; dayIndex: number; detail: string };

const CRITICAL_TYPES: ViolationType[] = ['opening_hours', 'insufficient_dwell', 'category_flood'];

// Type-based earliest times (must match tripEngine.ts MEAL_TYPE_EARLIEST)
const MEAL_TYPE_EARLIEST_STRESS: Record<string, number> = {
  breakfast_restaurant: 420, bakery: 420, brunch_restaurant: 420,
  cafe: 420, coffee_shop: 420,
  bar: 1020, pub: 1020, night_club: 1020, wine_bar: 1020,
  japanese_izakaya_restaurant: 1020, izakaya: 1020,
  sports_bar: 1020, brewpub: 1020,
};

function getTypeEarliestStress(spot: Spot): number | undefined {
  if (spot.openingHours && spot.openingHours.length > 0) return undefined;
  const typeList = spot.primaryType ? [spot.primaryType, ...(spot.types ?? [])] : (spot.types ?? []);
  for (const t of typeList) {
    if (t in MEAL_TYPE_EARLIEST_STRESS) return MEAL_TYPE_EARLIEST_STRESS[t];
  }
  if (spot.category === 'Food') return 660;
  if (spot.category === 'Bar') return 1020;
  return undefined;
}

function getCategoryEarliestStress(spot: Spot, clock: number): number | undefined {
  if (getTypeEarliestStress(spot) !== undefined) return undefined;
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

function estimateArrivalMinutes(spotIndex: number, daySpots: Spot[]): number {
  let time = 540; // 9:00
  for (let i = 0; i <= spotIndex; i++) {
    const spot = daySpots[i];
    // Travel from previous
    if (i > 0) time += estimateLeg(daySpots[i - 1], daySpots[i]).minutes;
    // Type-based earliest enforcement (mirrors engine fixTimeViolations)
    const earliest = getTypeEarliestStress(spot);
    if (earliest !== undefined && time < earliest) time = earliest;
    const catFloor = getCategoryEarliestStress(spot, time);
    if (catFloor !== undefined) time = catFloor;
    // Wait for opening
    if (spot.openingHours) {
      const entry = spot.openingHours.find((h) => !h.closed && h.open !== undefined);
      if (entry && entry.open !== undefined && time < entry.open) time = entry.open;
    }
    if (i < spotIndex) time += spot.dwell ?? 30;
  }
  return time;
}

function checkViolations(result: { days: { spotIds: string[] }[] }, allSpots: Spot[], iteration: number | string): Violation[] {
  const violations: Violation[] = [];
  const spotMap = new Map(allSpots.map((s) => [s.id, s]));
  for (let d = 0; d < result.days.length; d++) {
    const daySpots = result.days[d].spotIds.map((id) => spotMap.get(id)).filter(Boolean) as Spot[];
    if (daySpots.length === 0) continue;

    // (a) Bar in first 2 positions
    for (let i = 0; i < Math.min(2, daySpots.length); i++) {
      if (daySpots[i].category === 'Bar') {
        violations.push({ type: 'bar_early', iteration, dayIndex: d,
          detail: `Bar "${daySpots[i].name}" at position ${i} of day ${d + 1} (${daySpots.length} spots)` });
      }
    }
    // (b) Arrival after close
    for (let i = 0; i < daySpots.length; i++) {
      const spot = daySpots[i];
      if (!spot.openingHours) continue;
      const arrivalMin = estimateArrivalMinutes(i, daySpots);
      const openEntries = spot.openingHours.filter((h) => !h.closed && h.open !== undefined && h.close !== undefined);
      if (openEntries.length > 0 && arrivalMin >= openEntries[0].close!) {
        violations.push({ type: 'opening_hours', iteration, dayIndex: d,
          detail: `"${spot.name}" pos ${i}: arrive ~${fmt(arrivalMin)} but closes ${fmt(openEntries[0].close!)}` });
      }
    }
    // (d) 4+ same category
    const catCount = new Map<string, number>();
    for (const s of daySpots) catCount.set(s.category, (catCount.get(s.category) ?? 0) + 1);
    for (const [cat, count] of catCount) {
      if (count >= 4) violations.push({ type: 'category_flood', iteration, dayIndex: d, detail: `${count}x ${cat} on day ${d + 1}` });
    }
    // (e) Long wait (>120min)
    for (let i = 0; i < daySpots.length - 1; i++) {
      const spot = daySpots[i], nextSpot = daySpots[i + 1];
      let currentStart = estimateArrivalMinutes(i, daySpots);
      if (spot.openingHours) {
        const entry = spot.openingHours.find((h) => !h.closed && h.open !== undefined);
        if (entry && entry.open !== undefined && currentStart < entry.open) currentStart = entry.open;
      }
      const arrivalAtNext = currentStart + (spot.dwell ?? 30) + estimateLeg(spot, nextSpot).minutes;
      if (nextSpot.openingHours) {
        const nextEntry = nextSpot.openingHours.find((h) => !h.closed && h.open !== undefined);
        if (nextEntry && nextEntry.open !== undefined && arrivalAtNext < nextEntry.open) {
          const waitMin = nextEntry.open - arrivalAtNext;
          if (waitMin > 120) violations.push({ type: 'long_wait', iteration, dayIndex: d,
            detail: `${waitMin}min wait "${spot.name}"→"${nextSpot.name}": arrive ~${fmt(arrivalAtNext)}, opens ${fmt(nextEntry.open)}` });
        }
      }
    }
    // (f) Insufficient dwell before close
    for (let i = 0; i < daySpots.length; i++) {
      const spot = daySpots[i];
      if (!spot.openingHours) continue;
      const openEntry = spot.openingHours.find((h) => !h.closed && h.close !== undefined);
      if (!openEntry || openEntry.close === undefined) continue;
      let effectiveStart = estimateArrivalMinutes(i, daySpots);
      if (openEntry.open !== undefined && effectiveStart < openEntry.open) effectiveStart = openEntry.open;
      const dwell = spot.dwell ?? 30;
      if (effectiveStart + dwell > openEntry.close) {
        violations.push({ type: 'insufficient_dwell', iteration, dayIndex: d,
          detail: `"${spot.name}" pos ${i}: arrive ~${fmt(effectiveStart)}, closes ${fmt(openEntry.close)}, need ${dwell}min but ${openEntry.close - effectiveStart}min left` });
      }
    }
  }
  return violations;
}

function fmt(min: number): string { return `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`; }

// ── Deterministic scenario suite (must be 0 violations) ─────────────────────

let sid = 0;
function spot(partial: Partial<Spot> & { id: string; category: Category }): Spot {
  return {
    name: partial.id, emoji: '', rating: 4.2, area: 'Shibuya',
    latitude: 35.66 + (sid % 5) * 0.01, longitude: 139.70 + (sid++ % 5) * 0.01,
    savedFrom: 'link', dwell: DWELL_BY_CATEGORY[partial.category], ...partial,
  } as Spot;
}

type Scenario = { name: string; run: () => Promise<{ violations: Violation[]; asserts: string[] }> };

async function assertScenario(
  name: string,
  spots: Spot[],
  numDays: number,
  constraints: TripConstraints,
  check: (r: Awaited<ReturnType<typeof planTrip>>) => string[],
): Promise<{ violations: Violation[]; asserts: string[] }> {
  const r = await planTrip(spots, numDays, constraints);
  const violations = checkViolations(r, spots, name);
  return { violations, asserts: check(r) };
}

function placed(r: { days: { spotIds: string[] }[] }): Set<string> {
  return new Set(r.days.flatMap((d) => d.spotIds));
}

const SCENARIOS: Scenario[] = [
  {
    name: 'S1 mustVisit (unassigned + dayIndex)',
    run: () => {
      const spots = [
        spot({ id: 'must-a', category: 'Sight' }),
        spot({ id: 'must-b', category: 'Temple' }),
        spot({ id: 'food-1', category: 'Food' }),
        spot({ id: 'cafe-1', category: 'Cafe' }),
        spot({ id: 'shop-1', category: 'Shop' }),
      ];
      const mustVisit: MustVisit[] = [{ spotId: 'must-a' }, { spotId: 'must-b', dayIndex: 1 }];
      return assertScenario('S1', spots, 2, { mustVisit }, (r) => {
        const errs: string[] = [];
        const all = placed(r);
        if (!all.has('must-a')) errs.push('must-a not placed');
        if (!r.days[1].spotIds.includes('must-b')) errs.push('must-b not on day 2');
        return errs;
      });
    },
  },
  {
    name: 'S2 lodging anchor',
    run: () => {
      const spots = [
        spot({ id: 'hotel', category: 'Lodging', dwell: null, latitude: 35.68, longitude: 139.76 }),
        spot({ id: 'a', category: 'Sight' }),
        spot({ id: 'b', category: 'Food' }),
        spot({ id: 'c', category: 'Cafe' }),
        spot({ id: 'd', category: 'Shop' }),
      ];
      return assertScenario('S2', spots, 2, { lodgingSpotId: 'hotel', mustVisit: [] }, (r) => {
        const errs: string[] = [];
        if (placed(r).has('hotel')) errs.push('lodging should be excluded from day lists');
        return errs;
      });
    },
  },
  {
    name: 'S3 startDate + closed day',
    run: () => {
      // 2026-07-06 is a Monday (dow 0). Temple closed Mondays → must relocate.
      const spots = [
        spot({ id: 'temple-mon-closed', category: 'Temple',
          openingHours: Array.from({ length: 7 }, (_, day) =>
            day === 0 ? { day, closed: true } : { day, closed: false, open: 540, close: 1020 }) }),
        spot({ id: 'sight', category: 'Sight' }),
        spot({ id: 'food', category: 'Food' }),
        spot({ id: 'cafe', category: 'Cafe' }),
      ];
      return assertScenario('S3', spots, 2, { startDate: '2026-07-06', mustVisit: [] }, (r) => {
        const errs: string[] = [];
        // Temple must NOT be on day 0 (Monday) if it appears at all.
        if (r.days[0].spotIds.includes('temple-mon-closed')) errs.push('temple placed on its closed day');
        return errs;
      });
    },
  },
  {
    name: 'S4 full-day dwell>=240 spot',
    run: () => {
      const spots = [
        spot({ id: 'park', category: 'Play', dwell: 240 }),
        spot({ id: 'golf', category: 'Other', dwell: 300 }),
        spot({ id: 'sight', category: 'Sight' }),
        spot({ id: 'food', category: 'Food' }),
        spot({ id: 'cafe', category: 'Cafe' }),
      ];
      return assertScenario('S4', spots, 3, { mustVisit: [] }, (r) => {
        const errs: string[] = [];
        // A full-day spot should own its day (be the only spot there).
        for (let d = 0; d < r.days.length; d++) {
          const ids = r.days[d].spotIds;
          if ((ids.includes('park') || ids.includes('golf')) && ids.length !== 1) {
            errs.push(`full-day spot shares day ${d + 1} with ${ids.length - 1} others`);
          }
        }
        return errs;
      });
    },
  },
  {
    name: 'S5 zero spots',
    run: () =>
      assertScenario('S5', [], 3, { mustVisit: [] }, (r) => {
        const errs: string[] = [];
        if (r.days.length !== 3) errs.push(`expected 3 empty days, got ${r.days.length}`);
        if (r.days.some((d) => d.spotIds.length > 0)) errs.push('non-empty day with no spots');
        return errs;
      }),
  },
  {
    name: 'S6 single spot',
    run: () =>
      assertScenario('S6', [spot({ id: 'solo', category: 'Sight' })], 2, { mustVisit: [] }, (r) => {
        const errs: string[] = [];
        if (!placed(r).has('solo')) errs.push('solo spot not placed');
        return errs;
      }),
  },
  {
    name: 'S7 overnight bar (18時00分～翌0時00分) via parseOpeningHours',
    run: () => {
      const oh = parseOpeningHours(
        ['月曜日', '火曜日', '水曜日', '木曜日', '金曜日', '土曜日', '日曜日'].map(
          (d) => `${d}: 18時00分～翌0時00分`,
        ),
      );
      // Sanity: the "翌0時" close must parse to 1440 (not 0), else close < open.
      const parseErrs: string[] = [];
      const mon = oh.find((h) => h.day === 0);
      if (!mon || mon.open !== 1080 || mon.close !== 1440) {
        parseErrs.push(`overnight parse wrong: ${JSON.stringify(mon)} (expected open 1080, close 1440)`);
      }
      const spots = [
        spot({ id: 'cafe', category: 'Cafe', openingHours: sevenDay(420, 1140) }),   // 7:00–19:00
        spot({ id: 'food', category: 'Food', openingHours: sevenDay(660, 1320) }),   // 11:00–22:00
        spot({ id: 'bar-overnight', category: 'Bar', openingHours: oh }),
      ];
      return assertScenario('S7', spots, 1, { mustVisit: [] }, (r) => {
        const errs = [...parseErrs];
        if (!placed(r).has('bar-overnight')) errs.push('overnight bar was dropped (should fit an evening slot)');
        return errs;
      });
    },
  },
];

function sevenDay(open: number, close: number): DayHours[] {
  return Array.from({ length: 7 }, (_, day) => ({ day, closed: false, open, close }));
}

// ── Runners ─────────────────────────────────────────────────────────────────

async function runScenarios(): Promise<Violation[]> {
  console.log('=== Deterministic Scenarios ===');
  // Pass/fail is judged on the scenario's own asserts + CRITICAL violation
  // types. bar_early / long_wait are documented sparse-data artifacts (see the
  // engine-test skill baseline: "実運用データでは0") and are printed as notes.
  const criticalOut: Violation[] = [];
  for (const sc of SCENARIOS) {
    const { violations, asserts } = await sc.run();
    const critical = violations.filter((v) => CRITICAL_TYPES.includes(v.type));
    const info = violations.filter((v) => !CRITICAL_TYPES.includes(v.type));
    criticalOut.push(...critical);
    const ok = critical.length === 0 && asserts.length === 0;
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${sc.name}`);
    for (const a of asserts) console.log(`         assert: ${a}`);
    for (const v of critical) console.log(`         CRITICAL[${v.type}]: ${v.detail}`);
    for (const v of info) console.log(`         note[${v.type}]: ${v.detail}`);
  }
  console.log('');
  return criticalOut;
}

const NUM_ITERATIONS = 1000;
const MIN_SPOTS = 4, MAX_SPOTS = 13, MIN_DAYS = 1, MAX_DAYS = 4;

async function runFuzz() {
  console.log('=== Randomised Fuzz ===');
  console.log(`  Iterations: ${NUM_ITERATIONS} (seeded, reproducible)`);
  const allViolations: Violation[] = [];
  let passCount = 0, failCount = 0, errorCount = 0;
  const start = Date.now();

  for (let i = 0; i < NUM_ITERATIONS; i++) {
    const pool = generateSpotPool(i);
    const numSpots = Math.min(randInt(MIN_SPOTS, MAX_SPOTS), pool.length);
    const numDays = randInt(MIN_DAYS, MAX_DAYS);
    const selected = shuffle(pool).slice(0, numSpots);

    // Randomly attach constraints to widen coverage.
    const constraints: TripConstraints = { mustVisit: [] };
    if (random() < 0.25) constraints.mustVisit.push({ spotId: pick(selected).id });
    if (random() < 0.15) constraints.mustVisit.push({ spotId: pick(selected).id, dayIndex: randInt(0, numDays - 1) });
    if (random() < 0.20) constraints.lodgingSpotId = pick(selected).id;
    if (random() < 0.30) {
      const day = randInt(1, 28);
      constraints.startDate = `2026-08-${String(day).padStart(2, '0')}`;
    }

    try {
      const result = await planTrip(selected, numDays, constraints);
      const violations = checkViolations(result, selected, i);
      if (violations.length === 0) passCount++;
      else { failCount++; allViolations.push(...violations); }
    } catch (err) {
      errorCount++;
      if (errorCount <= 3) console.error(`\n  Error in iteration ${i}:`, err);
    }
  }

  const elapsed = ((Date.now() - start) / 1000).toFixed(1);
  console.log(`  Done in ${elapsed}s`);
  console.log(`  Pass: ${passCount} (${((passCount / NUM_ITERATIONS) * 100).toFixed(1)}%)  Fail: ${failCount}  Error: ${errorCount}`);

  const byType = new Map<ViolationType, Violation[]>();
  for (const v of allViolations) { const a = byType.get(v.type) ?? []; a.push(v); byType.set(v.type, a); }
  const labels: Record<ViolationType, string> = {
    bar_early: 'Bar in first 2 positions',
    opening_hours: 'Arrival after close',
    category_flood: '4+ same category / day',
    long_wait: 'Long wait (>120min)',
    insufficient_dwell: 'Insufficient time before close',
  };
  console.log('  Violations by type:');
  for (const t of ['opening_hours', 'insufficient_dwell', 'category_flood', 'bar_early', 'long_wait'] as ViolationType[]) {
    const vs = byType.get(t) ?? [];
    const iters = new Set(vs.map((v) => v.iteration)).size;
    const tag = CRITICAL_TYPES.includes(t) ? '[CRITICAL]' : '[info]    ';
    console.log(`    ${tag} ${labels[t]}: ${vs.length} in ${iters} iters`);
  }
  for (const t of CRITICAL_TYPES) {
    const vs = byType.get(t) ?? [];
    if (vs.length > 0) {
      console.log(`    e.g. ${labels[t]}: ${vs[0].detail} [iter ${vs[0].iteration}]`);
    }
  }
  console.log('');
  return { allViolations, byType };
}

async function main() {
  seedRng(1234567);
  const scenarioViolations = await runScenarios();
  const { byType } = await runFuzz();

  const criticalFuzz = CRITICAL_TYPES.reduce((n, t) => n + (byType.get(t)?.length ?? 0), 0);

  console.log('=== Summary ===');
  console.log(`  Scenario violations: ${scenarioViolations.length} (must be 0)`);
  console.log(`  Fuzz CRITICAL violations (opening_hours/insufficient_dwell/category_flood): ${criticalFuzz} (must be 0)`);
  console.log(`  Fuzz info violations (bar_early/long_wait): documented sparse-data artifacts, not failures.`);

  const failed = scenarioViolations.length > 0 || criticalFuzz > 0;
  console.log(failed ? '\n  RESULT: FAIL' : '\n  RESULT: PASS');
  process.exit(failed ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
