/**
 * Dedup / drop quality metric harness.
 *
 * Generates seeded scenarios that deliberately trigger category dedup (many
 * same-category spots spread over a wide area) and reports aggregate quality:
 *   - total travel minutes across all placed days
 *   - category concentration (sum of max same-category count per day)
 *   - placed / dropped counts
 *
 * Run before and after a tripEngine change to see the effect:
 *   node scripts/run-measure.mjs
 */
import { planTrip } from '../src/lib/tripEngine';
import { estimateLeg } from '../src/lib/geo';
import type { Spot, Category } from '../src/data/spots';
import type { TripConstraints } from '../src/data/trips';

let _seed = 0x12345;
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

const DWELL_BY_CATEGORY: Record<string, number> = {
  Cafe: 45, Food: 60, Bar: 90, Sight: 60, Temple: 45,
  Nature: 60, Shop: 45, Wellness: 90, Play: 120, Area: 90, Other: 30,
};
// Categories that make dedup fire (we over-generate these).
const FLOOD_CATS: Category[] = ['Cafe', 'Food', 'Sight', 'Shop'];
const AREAS = ['Shibuya', 'Shinjuku', 'Asakusa', 'Ueno', 'Ginza', 'Ikebukuro', 'Kichijoji'];

// Wider lat/lng span than the stress test so travel cost actually varies.
function makeSpot(id: string, category: Category, iter: number): Spot {
  const base = DWELL_BY_CATEGORY[category] ?? 45;
  return {
    id: `it${iter}_${id}`,
    name: `${category}_${id}`,
    category,
    emoji: '',
    rating: Math.round(rand(3.0, 5.0) * 10) / 10,
    area: pick(AREAS),
    latitude: rand(35.55, 35.85),
    longitude: rand(139.55, 139.95),
    savedFrom: 'link',
    dwell: base,
  } as Spot;
}

function generatePool(iter: number): Spot[] {
  const spots: Spot[] = [];
  let idx = 0;
  // Pick 1-2 categories to flood with 4-6 spots each → dedup triggers.
  const flood = FLOOD_CATS.filter(() => random() < 0.5);
  const floodCats = flood.length > 0 ? flood : [pick(FLOOD_CATS)];
  for (const cat of floodCats) {
    const n = randInt(4, 6);
    for (let i = 0; i < n; i++) spots.push(makeSpot(`${idx++}`, cat, iter));
  }
  // A few misc spots
  const misc: Category[] = ['Temple', 'Nature', 'Wellness', 'Bar', 'Area'];
  const m = randInt(2, 4);
  for (let i = 0; i < m; i++) spots.push(makeSpot(`${idx++}`, pick(misc), iter));
  return spots;
}

function dayTravel(daySpots: Spot[]): number {
  let t = 0;
  for (let i = 0; i < daySpots.length - 1; i++) t += estimateLeg(daySpots[i], daySpots[i + 1]).minutes;
  return t;
}

async function main() {
  seedRng(987654);
  const N = 400;
  let totalTravel = 0;
  let concentration = 0; // sum of (maxSameCat - 1) per day, i.e. redundancy pressure
  let placed = 0;
  let dropped = 0;
  let dedupDrops = 0;
  let daysWith3plus = 0;

  for (let i = 0; i < N; i++) {
    const pool = generatePool(i);
    const numDays = randInt(2, 4);
    const constraints: TripConstraints = { mustVisit: [] };
    const result = await planTrip(pool, numDays, constraints);
    const spotMap = new Map(pool.map((s) => [s.id, s]));

    for (const day of result.days) {
      const ds = day.spotIds.map((id) => spotMap.get(id)!).filter(Boolean);
      if (ds.length === 0) continue;
      totalTravel += dayTravel(ds);
      const cat = new Map<string, number>();
      for (const s of ds) cat.set(s.category, (cat.get(s.category) ?? 0) + 1);
      const maxCat = Math.max(...cat.values());
      concentration += maxCat - 1;
      if (maxCat >= 3) daysWith3plus++;
    }
    placed += result.days.reduce((n, d) => n + d.spotIds.length, 0);
    dropped += result.candidates.length;
    dedupDrops += result.candidateReasons.filter((c) => c.reason === 'categoryDup').length;
  }

  console.log(`Scenarios: ${N}`);
  console.log(`Total travel minutes:        ${totalTravel}`);
  console.log(`Category concentration sum:  ${concentration}  (Σ per-day (maxSameCat-1))`);
  console.log(`Days with >=3 same category: ${daysWith3plus}`);
  console.log(`Placed spots:                ${placed}`);
  console.log(`Dropped (all reasons):       ${dropped}`);
  console.log(`Dropped by categoryDup:      ${dedupDrops}`);
  console.log(`Avg travel/placed spot:      ${(totalTravel / placed).toFixed(2)} min`);
}

main().catch((e) => { console.error(e); process.exit(1); });
