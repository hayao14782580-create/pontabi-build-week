// Google Places API wrapper — calls Supabase Edge Functions (keys stay server-side).
// Uses authenticated session token when available.

import { getAccessToken } from '../store/AuthStore';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';

const fnUrl = (name: string) => `${SUPABASE_URL}/functions/v1/${name}`;

async function fnHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
}

// ---------- types ----------

export type PlaceResult = {
  placeId: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  primaryType: string | null;
  types: string[];
  rating: number | null;
  userRatingCount: number | null;
  businessStatus: string | null;
  photoName: string | null;
};

export type PlaceDetails = PlaceResult & {
  phone: string | null;
  website: string | null;
  googleMapsUri: string | null;
  openingHours: string[] | null;
  priceLevel: string | null;
  // Localized primary-type label (e.g. "コーヒーショップ・喫茶店"). Present once
  // the places-details Edge Function includes primaryTypeDisplayName.
  primaryTypeDisplay: string | null;
  // Set when the edge function served the place from the spots DB cache
  // instead of Google: photoPath is the stored storage path (photoName null).
  photoPath?: string | null;
  servedFrom?: 'google' | 'db';
};

// ---------- search (IDs-Only SKU: $0) ----------------------------------------

// Distinguishes a genuine 0-results answer (`ok: true, placeIds: []`) from a
// service/network failure (`ok: false`) so callers can tell "nothing found"
// from "couldn't reach the API". A 4xx (bad query) is treated as empty results;
// 429/5xx and network errors are treated as retryable failures.
export type SearchResult =
  | { ok: true; placeIds: string[] }
  | { ok: false };

export async function searchByTextIdsResult(query: string, maxResults = 5): Promise<SearchResult> {
  if (!SUPABASE_URL || !query.trim()) return { ok: true, placeIds: [] };

  try {
    const res = await fetch(fnUrl('places-search'), {
      method: 'POST',
      headers: await fnHeaders(),
      body: JSON.stringify({ query: query.trim(), maxResults }),
    });

    if (!res.ok) {
      if (res.status === 429 || res.status >= 500) return { ok: false };
      return { ok: true, placeIds: [] };
    }
    const data = await res.json();
    return { ok: true, placeIds: data.placeIds ?? [] };
  } catch {
    return { ok: false };
  }
}

// Convenience wrapper: returns just the ids, collapsing failure to []. Used by
// the multi-result flows (notes / search / screenshots) where a per-name error
// should simply yield no candidate rather than abort the whole batch.
export async function searchByTextIds(query: string, maxResults = 5): Promise<string[]> {
  const r = await searchByTextIdsResult(query, maxResults);
  return r.ok ? r.placeIds : [];
}

// ---------- details (Enterprise SKU: $20/1k) ---------------------------------

// Resolves null when Google has no such place. Throws when we could not reach
// the service (offline, 429, 5xx), so callers can retry instead of giving up.

export async function fetchPlaceDetails(
  placeId: string,
  options: { refreshPhoto?: boolean } = {},
): Promise<PlaceDetails | null> {
  if (!SUPABASE_URL) return null;

  const res = await fetch(fnUrl('places-details'), {
    method: 'POST',
    headers: await fnHeaders(),
    body: JSON.stringify({ placeId, refreshPhoto: options.refreshPhoto === true }),
  });

  if (!res.ok) {
    if (res.status === 429 || res.status >= 500) throw new Error(`places-details ${res.status}`);
    return null;
  }
  const data = await res.json();
  return data.place ?? null;
}

// ---------- photo ----------

export function getPhotoUrl(photoName: string, maxWidth = 800): string {
  return `${SUPABASE_URL}/functions/v1/places-photo?name=${encodeURIComponent(photoName)}&w=${maxWidth}`;
}
