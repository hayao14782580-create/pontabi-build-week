import { Platform } from 'react-native';

import type { Spot } from '../data/spots';

export type LatLng = { latitude: number; longitude: number };
export type TravelMode = 'walk' | 'car' | 'transit';

// Straight-line distance in km (Haversine).
export function haversineKm(a: LatLng, b: LatLng): number {
  const R = 6371;
  const dLat = ((b.latitude - a.latitude) * Math.PI) / 180;
  const dLon = ((b.longitude - a.longitude) * Math.PI) / 180;
  const lat1 = (a.latitude * Math.PI) / 180;
  const lat2 = (b.latitude * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.sin(dLon / 2) ** 2 * Math.cos(lat1) * Math.cos(lat2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// Road distance ≈ straight line × detour factor. No routing API — cheap estimate only.
const DETOUR = 1.3;

// Mode-aware travel-time heuristic for Japan trips (transit-centric).
//
// Distance thresholds (on detoured km):
//   d ≤ 1.5 km  → walk:          12.5 min/km (≈ 4.8 km/h)
//   1.5 < d ≤ 30 → urban transit: 10 min overhead + d at 22 km/h door-to-door
//   d > 30       → intercity:     25 min overhead + d at 60 km/h
//
// Final minutes = min(walk estimate, chosen-mode estimate) so a barely-over-
// threshold leg (e.g. 1.6 km) never costs more than walking it.

function walkMinutes(km: number): number {
  return km * 12.5; // 4.8 km/h → 12.5 min/km
}

export function inferMode(km: number): TravelMode {
  if (km <= 1.5) return 'walk';
  if (km <= 30) return 'transit';
  return 'car';
}

/**
 * Estimate travel between two points.
 *
 * @param modeOverride  When provided, forces the travel-time calculation to use
 *   this mode instead of the distance-inferred default.  Introduced for the
 *   multi-region engine: intra-region legs in car-dominant regions use 'car'
 *   speeds while the default walk/transit heuristic is preserved for all
 *   existing call-sites.
 */
export function estimateLeg(
  a: LatLng,
  b: LatLng,
  modeOverride?: TravelMode,
): { km: number; minutes: number; mode: TravelMode } {
  const straight = haversineKm(a, b);
  const km = straight * DETOUR;
  const mode = modeOverride ?? inferMode(km);

  let modeMinutes: number;
  switch (mode) {
    case 'walk':
      modeMinutes = walkMinutes(km);
      break;
    case 'transit':
      modeMinutes = 10 + (km / 22) * 60; // urban wait/transfer + door-to-door travel
      break;
    case 'car':
      modeMinutes = 25 + (km / 60) * 60; // 25 min overhead + travel at 60 km/h
      break;
  }

  // Never cost more than walking — a 1.6 km transit leg shouldn't exceed walk time
  const minutes = Math.max(1, Math.round(Math.min(walkMinutes(km), modeMinutes)));
  return { km, minutes, mode };
}

export function formatDistance(km: number): string {
  if (km < 1) return `${Math.round(km * 1000)}m`;
  return `${km.toFixed(1)}km`;
}

// Deep-link to the platform maps app for turn-by-turn directions.
export function mapsDirectionsUrl(dest: Spot, mode?: TravelMode): string {
  if (Platform.OS === 'ios') {
    const dirflg = mode === 'car' ? 'd' : mode === 'transit' ? 'r' : mode === 'walk' ? 'w' : undefined;
    return `http://maps.apple.com/?daddr=${dest.latitude},${dest.longitude}&q=${encodeURIComponent(dest.name)}${dirflg ? `&dirflg=${dirflg}` : ''}`;
  }
  const travelmode = mode === 'car' ? 'driving' : mode === 'transit' ? 'transit' : mode === 'walk' ? 'walking' : undefined;
  return `https://www.google.com/maps/dir/?api=1&destination=${dest.latitude},${dest.longitude}${travelmode ? `&travelmode=${travelmode}` : ''}`;
}

// Greedy nearest-neighbour ordering from the first spot — keeps a day's route coherent.
export function nearestNeighbourOrder(spots: Spot[]): Spot[] {
  if (spots.length <= 2) return spots;
  const remaining = [...spots];
  const ordered: Spot[] = [remaining.shift() as Spot];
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

// Total straight-line route distance for a list of spots (for the "8km" day summary).
export function routeKm(spots: Spot[]): number {
  let total = 0;
  for (let i = 0; i < spots.length - 1; i++) {
    total += haversineKm(spots[i], spots[i + 1]) * DETOUR;
  }
  return total;
}

// Fetch a walking route polyline via Mapbox Directions API.
// Free tier: 100,000 requests/month. Walking profile for pedestrian routes.
// Falls back to straight lines on failure or missing token.
const MAPBOX_TOKEN = process.env.EXPO_PUBLIC_MAPBOX_TOKEN ?? '';
const ROUTE_TIMEOUT = 8_000;

export async function fetchRoutePolyline(
  spots: LatLng[],
  mode: TravelMode = 'walk',
): Promise<LatLng[]> {
  if (spots.length < 2) return spots;
  if (!MAPBOX_TOKEN) return spots; // no token → straight-line fallback

  // Mapbox format: lon,lat;lon,lat;...
  const coords = spots.map((s) => `${s.longitude},${s.latitude}`).join(';');
  // Mapbox has no public-transit profile. Train + walk therefore uses the
  // walking line, while car days use the driving road network.
  const profile = mode === 'car' ? 'driving' : 'walking';
  const url = `https://api.mapbox.com/directions/v5/mapbox/${profile}/${coords}?overview=full&geometries=geojson&access_token=${MAPBOX_TOKEN}`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ROUTE_TIMEOUT);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return spots;
    const data = await res.json();
    const geojson: number[][] | undefined = data.routes?.[0]?.geometry?.coordinates;
    if (!geojson?.length) return spots;
    // GeoJSON is [lng, lat] — convert to {latitude, longitude}
    return geojson.map(([lng, lat]) => ({ latitude: lat, longitude: lng }));
  } catch {
    return spots;
  } finally {
    clearTimeout(timer);
  }
}

// Dominant area label for a group of spots (most common `area`).
export function dominantArea(spots: Spot[]): string {
  const counts = new Map<string, number>();
  spots.forEach((s) => counts.set(s.area, (counts.get(s.area) ?? 0) + 1));
  let best = spots[0]?.area ?? '';
  let bestN = 0;
  counts.forEach((n, area) => {
    if (n > bestN) {
      bestN = n;
      best = area;
    }
  });
  return best;
}
