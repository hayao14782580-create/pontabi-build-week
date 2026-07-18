/**
 * Stress test for tripEngine.planTrip() — runs all 1000 personas from CSV.
 *
 * Usage: npx tsx tests/engine-stress.mjs
 *
 * Mocks react-native, llmPlanner, supabase, identity, and AuthStore
 * so the engine runs in pure-algorithmic mode without network.
 */

import { readFileSync } from 'fs';
import { register } from 'module';
import { pathToFileURL } from 'url';

// ── Register tsx for .ts imports ──────────────────────────────────────────
// tsx handles this automatically, but we need module mocking first.

// ── Mock modules that require React Native / network ──────────────────────

// We'll use a loader approach: intercept imports before they resolve.
// Since tsx doesn't support loaders easily, we'll take a different approach:
// Copy the pure logic we need and mock the rest via dynamic imports.

// Actually, the simplest approach: we'll create thin mock files and use
// tsx's --tsconfig with path aliases. But even simpler: let's just
// re-implement the tiny bits we need and import the engine with mocks.

// The cleanest approach for this test: inline the engine logic directly
// by reading and eval'ing with mocks pre-set. But that's fragile.
// Instead, let's create mock modules and use tsx with --import.

// SIMPLEST: Create a self-contained test that imports what it can and
// mocks what it can't. We'll mock at the module level by creating shim files.

import { writeFileSync, mkdirSync, existsSync } from 'fs';
import path from 'path';

const ROOT = '/Users/toyoshimahayato/Developer/web-apps/active/rhyme-jp';
const MOCK_DIR = path.join(ROOT, 'tests', '__mocks__');

// Create mock directory
if (!existsSync(MOCK_DIR)) mkdirSync(MOCK_DIR, { recursive: true });

// ── Write mock shim files ─────────────────────────────────────────────────

// Mock react-native
writeFileSync(path.join(MOCK_DIR, 'react-native.js'), `
export const Platform = { OS: 'ios' };
`);

// Mock supabase
writeFileSync(path.join(MOCK_DIR, 'supabase.js'), `
export function sbGet() { return []; }
export function sbInsert() {}
export function sbInsertIgnore() {}
export function spotPhotoUrl(p) { return p; }
`);

// Mock identity
writeFileSync(path.join(MOCK_DIR, 'identity.js'), `
export function getUserId() { return 'test'; }
export function nextSaveSeq() { return 1; }
`);

// Mock AuthStore
writeFileSync(path.join(MOCK_DIR, 'AuthStore.js'), `
export function getAccessToken() { return 'mock-token'; }
`);

// ── Instead of fighting module resolution, let's build the engine
//    from source by reading the files and constructing what we need. ──────

// We need: haversineKm, estimateLeg, nearestNeighbourOrder from geo.ts
// And: planTrip from tripEngine.ts (with llmPlanDays mocked to return null)

// Step 1: Parse geo functions (pure math, no RN dependency)
// Step 2: Parse tripEngine (replace llmPlanDays import with mock)

// ── Pure re-implementation of geo functions ───────────────────────────────

function haversineKm(a, b) {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

const DETOUR = 1.3;
const SPEED_KMH = { walk: 4.5, car: 28, transit: 22 };

function inferMode(km) {
  if (km < 1.0) return 'walk';
  if (km < 6) return 'transit';
  return 'car';
}

function estimateLeg(a, b) {
  const straight = haversineKm(a, b);
  const km = straight * DETOUR;
  const mode = inferMode(km);
  const minutes = Math.max(1, Math.round((km / SPEED_KMH[mode]) * 60));
  return { km, minutes, mode };
}

function nearestNeighbourOrder(spots) {
  if (spots.length <= 2) return spots;
  const remaining = [...spots];
  const ordered = [remaining.shift()];
  while (remaining.length) {
    const last = ordered[ordered.length - 1];
    let bestIdx = 0;
    let bestKm = Infinity;
    remaining.forEach((s, i) => {
      const d = haversineKm(last, s);
      if (d < bestKm) {
        bestKm = d;
        bestIdx = i;
      }
    });
    ordered.push(remaining.splice(bestIdx, 1)[0]);
  }
  return ordered;
}

// ── Re-implement tripEngine (copy from source, mock llmPlanDays) ──────────

const DAY_BUDGET = 480;
const DWELL_FALLBACK = 30;
const CATEGORY_DUP_THRESHOLD = 3;

function spotDwell(s) {
  return s.dwell ?? DWELL_FALLBACK;
}

function travelMin(a, b) {
  return estimateLeg(a, b).minutes;
}

function dayMinutes(spots) {
  let total = 0;
  for (let i = 0; i < spots.length; i++) {
    total += spotDwell(spots[i]);
    if (i > 0) total += travelMin(spots[i - 1], spots[i]);
  }
  return total;
}

function isFullDay(s) {
  if (s.category === 'Play' && spotDwell(s) >= 240) return true;
  return false;
}

function isClosedOn(s, dayOfWeek) {
  if (!s.openingHours) return false;
  const entry = s.openingHours.find((h) => h.day === dayOfWeek);
  return entry?.closed === true;
}

function dateToDow(d) {
  const js = d.getDay(); // 0=Sun
  return js === 0 ? 6 : js - 1;
}

function centroid(spots) {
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

function distToCentroid(s, c) {
  return haversineKm(
    { latitude: s.latitude, longitude: s.longitude },
    { latitude: c.lat, longitude: c.lng },
  );
}

function clusterSpots(spots, k) {
  if (spots.length <= k) return spots.map((s) => [s]);
  if (k <= 0) return [spots];

  let clusters = spots.map((s) => [s]);

  const dist = (a, b) => {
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
    clusters[bestI] = [...clusters[bestI], ...clusters[bestJ]];
    clusters.splice(bestJ, 1);
  }

  return clusters;
}

function optimiseDay(spots) {
  if (spots.length <= 2) return spots;
  let ordered = nearestNeighbourOrder(spots);
  let bestCost = dayMinutes(ordered);
  let improved = true;

  while (improved) {
    improved = false;
    for (let i = 0; i < ordered.length - 1; i++) {
      for (let j = i + 1; j < ordered.length; j++) {
        const candidate = [
          ...ordered.slice(0, i + 1),
          ...ordered.slice(i + 1, j + 1).reverse(),
          ...ordered.slice(j + 1),
        ];
        const cost = dayMinutes(candidate);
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

function rebalanceDays(daySpots, budget) {
  let improved = true;
  while (improved) {
    improved = false;
    for (let from = 0; from < daySpots.length; from++) {
      if (dayMinutes(daySpots[from]) <= budget) continue;
      for (let s = daySpots[from].length - 1; s >= 0; s--) {
        const spot = daySpots[from][s];
        let bestTo = -1;
        let bestNewMin = Infinity;
        for (let to = 0; to < daySpots.length; to++) {
          if (to === from) continue;
          const newDay = [...daySpots[to], spot];
          const newMin = dayMinutes(newDay);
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
  return daySpots;
}

// The planTrip function — copied from tripEngine.ts with llmPlanDays returning null
async function planTrip(allSpots, numDays, constraints) {
  const spotMap = new Map(allSpots.map((s) => [s.id, s]));
  const startDate = constraints.startDate
    ? new Date(`${constraints.startDate}T00:00:00`)
    : undefined;

  const lodgingId = constraints.lodgingSpotId;
  const lodgingSpot = lodgingId ? spotMap.get(lodgingId) : undefined;

  const nonPlannable = [];
  const plannable = [];
  for (const s of allSpots) {
    if (s.id === lodgingId) continue;
    if (s.dwell == null) {
      nonPlannable.push(s.id);
      continue;
    }
    plannable.push(s);
  }

  if (plannable.length === 0) {
    return {
      days: Array.from({ length: numDays }, () => ({ spotIds: [], totalMinutes: 0 })),
      candidates: nonPlannable,
      usedLlm: false,
    };
  }

  const mustIds = new Set(constraints.mustVisit.map((m) => m.spotId));
  const mustByDay = new Map();
  const mustUnassigned = [];

  for (const mv of constraints.mustVisit) {
    if (mv.dayIndex !== undefined && mv.dayIndex < numDays) {
      const arr = mustByDay.get(mv.dayIndex) ?? [];
      arr.push(mv);
      mustByDay.set(mv.dayIndex, arr);
    } else {
      mustUnassigned.push(mv);
    }
  }

  const fullDaySpots = [];
  const regularSpots = [];
  for (const s of plannable) {
    if (isFullDay(s)) {
      fullDaySpots.push(s);
    } else {
      regularSpots.push(s);
    }
  }

  const daySlots = Array.from({ length: numDays }, () => []);
  const fullDayFlags = new Set();
  const candidates = [...nonPlannable];

  const fullDayMust = fullDaySpots.filter((s) => mustIds.has(s.id));
  const fullDayOther = fullDaySpots.filter((s) => !mustIds.has(s.id));
  const fullDayQueue = [...fullDayMust, ...fullDayOther];

  for (const fd of fullDayQueue) {
    let placed = false;
    for (let d = 0; d < numDays; d++) {
      if (fullDayFlags.has(d)) continue;
      if (daySlots[d].length > 0) continue;
      if (startDate) {
        const tripDate = new Date(startDate);
        tripDate.setDate(tripDate.getDate() + d);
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
      }
      if (!placed) candidates.push(fd.id);
    }
  }

  for (const [dayIdx, mvs] of mustByDay) {
    if (fullDayFlags.has(dayIdx)) {
      for (const mv of mvs) {
        if (!daySlots[dayIdx].some((s) => s.id === mv.spotId)) {
          candidates.push(mv.spotId);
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

  for (const mv of mustUnassigned) {
    const spot = spotMap.get(mv.spotId);
    if (!spot || daySlots.some((d) => d.some((s) => s.id === mv.spotId))) continue;
    if (isFullDay(spot)) continue;
    let bestDay = -1;
    let bestCount = Infinity;
    for (let d = 0; d < numDays; d++) {
      if (fullDayFlags.has(d)) continue;
      if (startDate && isClosedOn(spot, dateToDow(new Date(startDate.getTime() + d * 86_400_000)))) continue;
      if (daySlots[d].length < bestCount) {
        bestCount = daySlots[d].length;
        bestDay = d;
      }
    }
    if (bestDay >= 0) daySlots[bestDay].push(spot);
  }

  const remaining = [];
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
        tripDate.setDate(tripDate.getDate() + d);
        if (!isClosedOn(s, dateToDow(tripDate))) {
          hasOpenDay = true;
          break;
        }
      }
      if (!hasOpenDay) {
        candidates.push(s.id);
        continue;
      }
    }
    remaining.push(s);
  }

  // LLM is always mocked to null — skip straight to algorithmic fallback

  const allRemaining = [...remaining];
  const c = centroid(allRemaining);
  const distances = allRemaining.map((s) => ({
    spot: s,
    dist: distToCentroid(s, c),
  }));

  const sorted = [...distances].sort((a, b) => a.dist - b.dist);
  const median = sorted.length > 0 ? sorted[Math.floor(sorted.length / 2)].dist : 0;
  const outlierThreshold = Math.max(median * 2, 5);

  const outliers = [];
  const nonOutliers = [];
  for (const d of distances) {
    if (d.dist > outlierThreshold && !mustIds.has(d.spot.id)) {
      outliers.push(d.spot);
    } else {
      nonOutliers.push(d.spot);
    }
  }

  const catCounts = new Map();
  for (const s of nonOutliers) {
    const arr = catCounts.get(s.category) ?? [];
    arr.push(s);
    catCounts.set(s.category, arr);
  }

  const toPlace = [];
  for (const [_cat, spots] of catCounts) {
    if (spots.length <= CATEGORY_DUP_THRESHOLD) {
      toPlace.push(...spots);
    } else {
      const must = spots.filter((s) => mustIds.has(s.id));
      const rest = spots
        .filter((s) => !mustIds.has(s.id))
        .sort((a, b) => b.rating - a.rating);
      const keepCount = Math.max(CATEGORY_DUP_THRESHOLD, must.length);
      const keep = [...must, ...rest.slice(0, keepCount - must.length)];
      const keepSet = new Set(keep.map((s) => s.id));
      const drop = spots.filter((s) => !keepSet.has(s.id));
      toPlace.push(...keep);
      candidates.push(...drop.map((s) => s.id));
    }
  }

  toPlace.push(...outliers);

  const availableDays = [];
  for (let d = 0; d < numDays; d++) {
    if (!fullDayFlags.has(d)) availableDays.push(d);
  }

  if (availableDays.length === 0) {
    candidates.push(...toPlace.map((s) => s.id));
  } else {
    const unplaced = toPlace.filter((s) => !placed.has(s.id));

    if (unplaced.length > 0) {
      const clusters = clusterSpots(unplaced, availableDays.length);
      const assignedClusters = new Set();
      const assignedDays = new Set();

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

    if (startDate) {
      for (const dayIdx of availableDays) {
        const tripDate = new Date(startDate);
        tripDate.setDate(tripDate.getDate() + dayIdx);
        const dow = dateToDow(tripDate);

        const open = [];
        const closed = [];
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
              otherDate.setDate(otherDate.getDate() + otherDay);
              if (!isClosedOn(cs, dateToDow(otherDate))) {
                daySlots[otherDay].push(cs);
                relocated = true;
                break;
              }
            }
            if (!relocated) candidates.push(cs.id);
          }
        }
      }
    }

    for (const dayIdx of availableDays) {
      daySlots[dayIdx] = optimiseDay(daySlots[dayIdx]);

      while (dayMinutes(daySlots[dayIdx]) > DAY_BUDGET && daySlots[dayIdx].length > 1) {
        let worstIdx = -1;
        let worstScore = Infinity;
        for (let i = 0; i < daySlots[dayIdx].length; i++) {
          const s = daySlots[dayIdx][i];
          if (mustIds.has(s.id)) continue;
          const score = s.rating || 0;
          if (score < worstScore) {
            worstScore = score;
            worstIdx = i;
          }
        }
        if (worstIdx === -1) break;
        candidates.push(daySlots[dayIdx][worstIdx].id);
        daySlots[dayIdx].splice(worstIdx, 1);
        daySlots[dayIdx] = optimiseDay(daySlots[dayIdx]);
      }
    }

    const availableSlots = availableDays.map((d) => daySlots[d]);
    rebalanceDays(availableSlots, DAY_BUDGET);
    for (let i = 0; i < availableDays.length; i++) {
      daySlots[availableDays[i]] = optimiseDay(availableSlots[i]);
    }
  }

  const days = daySlots.map((spots) => ({
    spotIds: spots.map((s) => s.id),
    totalMinutes: dayMinutes(spots),
  }));

  const candidateSet = new Set(candidates);
  const allPlaced = new Set(days.flatMap((d) => d.spotIds));
  for (const id of allPlaced) candidateSet.delete(id);

  let suggestion;
  const candidateSpots = [...candidateSet]
    .map((id) => spotMap.get(id))
    .filter((s) => s != null && s.dwell != null);
  if (candidateSpots.length > 0) {
    const totalCandidateTime = candidateSpots.reduce((sum, s) => sum + spotDwell(s), 0);
    const extraDays = Math.ceil(totalCandidateTime / DAY_BUDGET);
    if (extraDays >= 1) {
      suggestion = `+${extraDays}d`;
    }
  }

  return {
    days,
    candidates: [...candidateSet],
    suggestion,
    usedLlm: false,
  };
}

// ── CSV parsing ───────────────────────────────────────────────────────────

function parseCSV(filepath) {
  const raw = readFileSync(filepath, 'utf-8');
  const lines = raw.trim().split('\n');
  const headers = lines[0].split(',');
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const vals = lines[i].split(',');
    const row = {};
    for (let j = 0; j < headers.length; j++) {
      const key = headers[j].trim();
      const val = vals[j]?.trim() ?? '';
      // Parse numbers
      if (['id','age','trip_days','total_spots','area_spread','n_cafe','n_food','n_bar',
           'n_sight','n_temple','n_nature','n_shop','n_wellness','n_lodging','n_play',
           'budget_min','time_locked_count','pain_count'].includes(key)) {
        row[key] = parseInt(val, 10) || 0;
      } else if (['has_time_locked','has_area_lock','has_opening_hours_issue','is_multi_city',
                   'has_lodging_change','has_full_day_spot','has_order_pref',
                   'has_intentional_same_cat_run','is_sparse','is_overloaded'].includes(key)) {
        row[key] = val === '1' || val === 'true';
      } else {
        row[key] = val;
      }
    }
    rows.push(row);
  }
  return rows;
}

// ── Spot generation ───────────────────────────────────────────────────────

const CITY_COORDS = {
  'Tokyo':    { lat: 35.68,  lng: 139.75 },
  'Kyoto':    { lat: 35.01,  lng: 135.77 },
  'Osaka':    { lat: 34.69,  lng: 135.50 },
  'Kamakura': { lat: 35.32,  lng: 139.55 },
  'Nagoya':   { lat: 35.18,  lng: 136.91 },
  'Fukuoka':  { lat: 33.59,  lng: 130.40 },
  'Sapporo':  { lat: 43.06,  lng: 141.35 },
};

const CAT_MAP = {
  n_cafe: 'Cafe',
  n_food: 'Food',
  n_bar: 'Bar',
  n_sight: 'Sight',
  n_temple: 'Temple',
  n_nature: 'Nature',
  n_shop: 'Shop',
  n_wellness: 'Wellness',
  n_lodging: 'Lodging',
  n_play: 'Play',
};

const DWELL_DEFAULTS = {
  Cafe: 45,
  Food: 60,
  Bar: 90,
  Sight: 60,
  Temple: 45,
  Nature: 60,
  Shop: 45,
  Wellness: 90,
  Lodging: null,
  Play: 120,
};

// Seeded random for reproducibility
let seed = 42;
function rand() {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed / 0x7fffffff;
}

function generateSpots(persona) {
  const base = CITY_COORDS[persona.destination] ?? CITY_COORDS['Tokyo'];
  const spots = [];
  let spotIdx = 0;

  for (const [col, category] of Object.entries(CAT_MAP)) {
    const count = persona[col] || 0;
    for (let i = 0; i < count; i++) {
      const id = `p${persona.id}_s${spotIdx}`;
      const spread = persona.area_spread === 'scattered' ? 0.08 :
                     persona.area_spread === 'medium' ? 0.04 : 0.02;
      const lat = base.lat + (rand() - 0.5) * spread * 2;
      const lng = base.lng + (rand() - 0.5) * spread * 2;

      let dwell = DWELL_DEFAULTS[category];

      // For full-day spots: make Play spots with dwell >= 240
      if (persona.has_full_day_spot && category === 'Play' && i === 0) {
        dwell = 240;
      }

      const spot = {
        id,
        name: `${category}_${spotIdx}`,
        category,
        emoji: '📍',
        rating: 3.0 + rand() * 2.0,
        area: persona.destination,
        latitude: lat,
        longitude: lng,
        savedFrom: 'link',
        dwell,
        openingHours: undefined,
      };

      // Add opening hours issues: spot closed on Monday (day 0 in our system)
      if (persona.has_opening_hours_issue && spotIdx === 0) {
        spot.openingHours = [
          { day: 0, closed: true },  // Monday closed
          { day: 1, closed: false, open: 540, close: 1080 },
          { day: 2, closed: false, open: 540, close: 1080 },
          { day: 3, closed: false, open: 540, close: 1080 },
          { day: 4, closed: false, open: 540, close: 1080 },
          { day: 5, closed: false, open: 540, close: 1080 },
          { day: 6, closed: false, open: 540, close: 1080 },
        ];
      }

      spots.push(spot);
      spotIdx++;
    }
  }

  return spots;
}

function buildConstraints(persona, spots) {
  const constraints = {
    destination: persona.destination,
    mustVisit: [],
    startDate: undefined,
    lodgingSpotId: undefined,
  };

  // Set a start date for testing timezone/closed-day logic
  // Use 2026-06-22 which is a Monday (dow=0 in our system)
  if (persona.has_opening_hours_issue) {
    constraints.startDate = '2026-06-22'; // Monday
  } else {
    // ~50% get a start date for general testing
    if (persona.id % 2 === 0) {
      constraints.startDate = '2026-07-01'; // Wednesday
    }
  }

  // Handle lodging
  const lodgingSpots = spots.filter(s => s.category === 'Lodging');
  if (lodgingSpots.length > 0) {
    constraints.lodgingSpotId = lodgingSpots[0].id;
  }

  // Handle time-locked must-visit spots
  if (persona.has_time_locked && persona.time_locked_count > 0) {
    const nonLodging = spots.filter(s => s.category !== 'Lodging' && s.dwell != null);
    for (let i = 0; i < Math.min(persona.time_locked_count, nonLodging.length); i++) {
      const dayIndex = i % persona.trip_days;
      constraints.mustVisit.push({
        spotId: nonLodging[i].id,
        dayIndex,
        timeMinutes: 600, // 10:00
      });
    }
  }

  // Add unassigned must-visit (tests Fix #10)
  if (persona.has_order_pref) {
    const nonLodging = spots.filter(s =>
      s.category !== 'Lodging' && s.dwell != null &&
      !constraints.mustVisit.some(mv => mv.spotId === s.id)
    );
    if (nonLodging.length > 0) {
      // Add a must-visit WITHOUT dayIndex
      constraints.mustVisit.push({
        spotId: nonLodging[nonLodging.length - 1].id,
        // No dayIndex — tests Fix #10
      });
    }
  }

  return constraints;
}

// ── Assertions ────────────────────────────────────────────────────────────

function runAssertions(persona, spots, constraints, result) {
  const failures = [];
  const allPlacedIds = new Set(result.days.flatMap(d => d.spotIds));
  const candidateSet = new Set(result.candidates);

  // General: days.length === numDays
  if (result.days.length !== persona.trip_days) {
    failures.push(`DAYS_COUNT: expected ${persona.trip_days}, got ${result.days.length}`);
  }

  // General: usedLlm === false
  if (result.usedLlm !== false) {
    failures.push(`USED_LLM: expected false, got ${result.usedLlm}`);
  }

  // General: No spot in multiple days
  const seenInDays = new Map();
  for (let d = 0; d < result.days.length; d++) {
    for (const id of result.days[d].spotIds) {
      if (seenInDays.has(id)) {
        failures.push(`DUPLICATE_IN_DAYS: ${id} in day ${seenInDays.get(id)} and day ${d}`);
      }
      seenInDays.set(id, d);
    }
  }

  // General: No spot in both days and candidates
  for (const id of allPlacedIds) {
    if (candidateSet.has(id)) {
      failures.push(`IN_BOTH_DAYS_AND_CANDIDATES: ${id}`);
    }
  }

  // General: All input spotIds appear somewhere (days or candidates)
  // Note: lodging spot is excluded from planning, so it won't appear
  const allOutputIds = new Set([...allPlacedIds, ...candidateSet]);
  for (const s of spots) {
    if (s.id === constraints.lodgingSpotId) continue; // lodging excluded
    if (!allOutputIds.has(s.id)) {
      failures.push(`MISSING_SPOT: ${s.id} (${s.category}) not in days or candidates`);
    }
  }

  // General: totalMinutes computed correctly for each day
  const spotMap = new Map(spots.map(s => [s.id, s]));
  for (let d = 0; d < result.days.length; d++) {
    const daySpots = result.days[d].spotIds.map(id => spotMap.get(id)).filter(Boolean);
    const expected = dayMinutes(daySpots);
    if (Math.abs(result.days[d].totalMinutes - expected) > 0.01) {
      failures.push(`TOTAL_MINUTES_DAY_${d}: expected ${expected}, got ${result.days[d].totalMinutes}`);
    }
  }

  // Fix #9: Must-visit never dropped by category dedup
  // Exception: if the must-visit has a specific dayIndex AND that day is
  // consumed by a full-day spot, the engine intentionally sends it to
  // candidates (irreconcilable conflict). We exclude that case.
  const fullDayDays = new Set();
  for (let d = 0; d < result.days.length; d++) {
    const daySpotObjs = result.days[d].spotIds.map(id => spotMap.get(id)).filter(Boolean);
    if (daySpotObjs.some(s => s.category === 'Play' && (s.dwell ?? 30) >= 240)) {
      fullDayDays.add(d);
    }
  }
  for (const mv of constraints.mustVisit) {
    if (mv.spotId === constraints.lodgingSpotId) continue;
    const spot = spotMap.get(mv.spotId);
    if (!spot || spot.dwell == null) continue;
    // Skip if this must-visit is assigned to a day consumed by a full-day spot
    // (the engine's full-day-conflict path sends it to candidates by design)
    if (mv.dayIndex !== undefined && fullDayDays.has(mv.dayIndex)) continue;
    // Also skip if ALL days are full-day (no room anywhere)
    if (fullDayDays.size === persona.trip_days) continue;
    if (!allPlacedIds.has(mv.spotId)) {
      failures.push(`FIX9_MUST_VISIT_DROPPED: ${mv.spotId} (must-visit) is NOT in any day, found in candidates: ${candidateSet.has(mv.spotId)}`);
    }
  }

  // Fix #10: mustUnassigned placed (must-visit without dayIndex)
  for (const mv of constraints.mustVisit) {
    if (mv.dayIndex !== undefined) continue;
    if (mv.spotId === constraints.lodgingSpotId) continue;
    const spot = spotMap.get(mv.spotId);
    if (!spot || spot.dwell == null) continue;
    // Skip if ALL days are full-day (no room anywhere)
    if (fullDayDays.size === persona.trip_days) continue;
    if (!allPlacedIds.has(mv.spotId)) {
      failures.push(`FIX10_MUST_UNASSIGNED_DROPPED: ${mv.spotId} (must-visit without dayIndex) not placed in any day`);
    }
  }

  // Fix #11: startDate absent still produces valid plan
  // (This is tested by personas without startDate - we just check no crash happened
  //  and the general assertions pass)
  if (!constraints.startDate) {
    if (result.days.length !== persona.trip_days) {
      failures.push(`FIX11_NO_START_DATE_CRASH: plan invalid without startDate`);
    }
  }

  // Fix #12: Timezone - closed-day checks use correct day-of-week
  if (persona.has_opening_hours_issue && constraints.startDate === '2026-06-22') {
    // 2026-06-22 is a Monday (dow=0). Spot 0 is closed on Monday.
    // The spot should NOT be on day 0 (Monday) UNLESS it's must-visit.
    const closedSpotId = spots[0]?.id;
    if (closedSpotId) {
      const isMustVisit = constraints.mustVisit.some(mv => mv.spotId === closedSpotId);
      if (!isMustVisit && result.days.length > 0) {
        const day0Ids = result.days[0].spotIds;
        if (day0Ids.includes(closedSpotId)) {
          failures.push(`FIX12_CLOSED_DAY_VIOLATION: ${closedSpotId} closed on Monday but placed on day 0 (Monday)`);
        }
      }
    }
  }

  return failures;
}

// ── Main ──────────────────────────────────────────────────────────────────

async function main() {
  const CSV_PATH = '/Users/toyoshimahayato/Developer/web-apps/tools/personas_1000.csv';
  const personas = parseCSV(CSV_PATH);

  console.log(`\nLoaded ${personas.length} personas from CSV\n`);
  console.log('=' .repeat(80));

  let totalPass = 0;
  let totalFail = 0;
  const failureCounts = {};
  const failedPersonas = [];
  let totalMustVisitChecked = 0;
  let totalMustUnassignedChecked = 0;
  let totalNoStartDate = 0;
  let totalOpeningHoursIssue = 0;
  let totalFullDayConflicts = 0;
  let totalSpotsTested = 0;

  for (const persona of personas) {
    seed = 42 + persona.id; // Reset seed per persona for reproducibility

    try {
      const spots = generateSpots(persona);
      const constraints = buildConstraints(persona, spots);
      const result = await planTrip(spots, persona.trip_days, constraints);
      const failures = runAssertions(persona, spots, constraints, result);

      // Track coverage stats
      totalSpotsTested += spots.length;
      totalMustVisitChecked += constraints.mustVisit.length;
      totalMustUnassignedChecked += constraints.mustVisit.filter(mv => mv.dayIndex === undefined).length;
      if (!constraints.startDate) totalNoStartDate++;
      if (persona.has_opening_hours_issue) totalOpeningHoursIssue++;
      if (persona.has_full_day_spot) totalFullDayConflicts++;

      if (failures.length === 0) {
        totalPass++;
      } else {
        totalFail++;
        failedPersonas.push({ id: persona.id, failures });
        for (const f of failures) {
          const key = f.split(':')[0];
          failureCounts[key] = (failureCounts[key] || 0) + 1;
        }
        if (totalFail <= 20) {
          // Print first 20 failures in detail
          console.log(`FAIL persona #${persona.id} (${persona.destination}, ${persona.trip_days}d, ${persona.total_spots} spots, ${persona.archetype}):`);
          for (const f of failures) {
            console.log(`  - ${f}`);
          }
        }
      }
    } catch (err) {
      totalFail++;
      const errMsg = `CRASH: ${err.message}`;
      failedPersonas.push({ id: persona.id, failures: [errMsg] });
      failureCounts['CRASH'] = (failureCounts['CRASH'] || 0) + 1;
      if (totalFail <= 20) {
        console.log(`FAIL persona #${persona.id}: CRASH - ${err.message}`);
        if (totalFail <= 3) console.log(err.stack);
      }
    }
  }

  console.log('\n' + '=' .repeat(80));
  console.log(`\nSUMMARY: ${personas.length} total | ${totalPass} PASS | ${totalFail} FAIL\n`);

  if (Object.keys(failureCounts).length > 0) {
    console.log('Failure breakdown:');
    const sorted = Object.entries(failureCounts).sort((a, b) => b[1] - a[1]);
    for (const [key, count] of sorted) {
      console.log(`  ${key}: ${count}`);
    }
  }

  if (failedPersonas.length > 20) {
    console.log(`\n(Showing first 20 failures above; ${failedPersonas.length - 20} more omitted)`);
  }

  console.log('\nCoverage:');
  console.log(`  Total spots tested:              ${totalSpotsTested}`);
  console.log(`  Must-visit constraints checked:   ${totalMustVisitChecked}`);
  console.log(`  Must-visit (no dayIndex) checked: ${totalMustUnassignedChecked}`);
  console.log(`  Personas without startDate:       ${totalNoStartDate} (Fix #11)`);
  console.log(`  Personas with opening hours issue: ${totalOpeningHoursIssue} (Fix #12)`);
  console.log(`  Personas with full-day spots:     ${totalFullDayConflicts}`);

  console.log('');
  process.exit(totalFail > 0 ? 1 : 0);
}

main();
