// Edge Function: Google Places Details (Enterprise SKU: $20/1k)
// Only called for genuinely new spots not in DB cache.
//
// Cache strategy: query public.spots by place_id before calling Google.
// This catches (a) spots saved by other users after client app-start,
// (b) spots resolved but never saved (analysis results discarded),
// (c) clients with failed fetchSpots on startup.
// On DB hit → return $0 (servedFrom: 'db').
// On DB miss → fall through to Google (servedFrom: 'google').
//
// NOTE: we do NOT write to public.spots from this function on a Google hit.
// The client insert flow owns all writes to public.spots (via insertSpot).
// Writing here would create a duplicate-write race and bypass the client's
// photo-upload step (photo_path would be null for server-written rows).

import { corsHeaders, corsResponse, errorResponse, ipRateLimited, jsonResponse, verifyAuth } from '../_shared/cors.ts';

const API_KEY = Deno.env.get('GOOGLE_PLACES_API_KEY') ?? '';
const BASE = 'https://places.googleapis.com/v1';

// DO NOT ADD editorialSummary or reviews — triggers Enterprise+Atmosphere ($25/1k).
const DETAIL_FIELDS = [
  'id', 'photos',
  'formattedAddress', 'location', 'types',
  'displayName', 'primaryType', 'primaryTypeDisplayName', 'businessStatus', 'googleMapsUri',
  'rating', 'userRatingCount',
  // Not currentOpeningHours: rows are kept permanently, and that field describes
  // only the next 7 days, so a holiday closure would be saved as a weekly one.
  'regularOpeningHours',
  'internationalPhoneNumber', 'websiteUri', 'priceLevel',
].join(',');

// Photo recovery only needs the photo resource name. id + photos alone bill as
// "Place Details Essentials (IDs Only)" ($0); adding any other field here moves
// the whole request to a paid SKU.
const PHOTO_ONLY_FIELDS = 'id,photos';

// Best-effort per-user burst guard (in-memory, per instance). Not a substitute
// for a real per-user quota — just cheap protection against a single caller
// hammering the billed Enterprise SKU on a hot instance.
const RL_WINDOW_MS = 10_000;
const RL_MAX = 20;
const rlHits = new Map<string, number[]>();

function rateLimited(userId: string): boolean {
  const now = Date.now();
  const hits = (rlHits.get(userId) ?? []).filter((t) => now - t < RL_WINDOW_MS);
  hits.push(now);
  rlHits.set(userId, hits);
  if (rlHits.size > 5000) rlHits.clear(); // crude memory cap
  return hits.length > RL_MAX;
}

// ---------- DB cache lookup --------------------------------------------------

// Row shape returned by PostgREST for public.spots.
// Only the fields we use are typed; the rest are ignored.
interface SpotRow {
  place_id: string;
  name: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  primary_type: string | null;
  primary_type_display: string | null;
  types: string[] | null;
  rating: number | null;
  user_rating_count: number | null;
  business_status: string | null;
  photo_path: string | null;
  phone: string | null;
  website: string | null;
  google_maps_uri: string | null;
  // stored as jsonb string[] — weekday description strings (same format as
  // Google's regularOpeningHours.weekdayDescriptions).
  opening_hours: string[] | null;
  price_level: string | null;
}

async function lookupSpotInDb(placeId: string): Promise<SpotRow | null> {
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

  if (!supabaseUrl || !serviceKey) return null;

  try {
    const url = `${supabaseUrl}/rest/v1/spots?place_id=eq.${encodeURIComponent(placeId)}&select=*&limit=1`;
    const res = await fetch(url, {
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        Accept: 'application/json',
      },
    });

    if (!res.ok) {
      console.warn('DB lookup failed:', res.status, await res.text());
      return null;
    }

    const rows: SpotRow[] = await res.json();
    return rows.length > 0 ? rows[0] : null;
  } catch (e) {
    console.warn('DB lookup error:', e);
    return null;
  }
}

// Map a DB row to the same response shape the Google path produces.
// openingHours: DB stores a jsonb string[] of weekday descriptions — exactly
// the same format as Google's regularOpeningHours.weekdayDescriptions, so we
// pass it through directly. Client calls parseOpeningHours(string[]) on it.
function dbRowToPlace(row: SpotRow) {
  return {
    placeId: row.place_id,
    name: row.name ?? '',
    address: row.address ?? '',
    latitude: row.lat ?? 0,
    longitude: row.lng ?? 0,
    primaryType: row.primary_type ?? null,
    primaryTypeDisplay: row.primary_type_display ?? null,
    types: row.types ?? [],
    rating: row.rating ?? null,
    userRatingCount: row.user_rating_count ?? null,
    businessStatus: row.business_status ?? null,
    // DB stores the uploaded photo path, not a Google photo resource name.
    // photoName is null so the client won't try to call places-photo with it.
    // photoPath lets the client (or a future upgrade) build a CDN URL via
    // spotPhotoUrl(path) in src/lib/supabase.ts.
    photoName: null as string | null,
    photoPath: row.photo_path ?? null,
    phone: row.phone ?? null,
    website: row.website ?? null,
    googleMapsUri: row.google_maps_uri ?? null,
    // Pass through the stored string[] directly — identical shape to Google's
    // regularOpeningHours.weekdayDescriptions (see migration 20260615100001).
    openingHours: row.opening_hours ?? null,
    priceLevel: row.price_level ?? null,
    servedFrom: 'db' as const,
  };
}

// ---------- main handler -----------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  if (ipRateLimited(req, { max: 30, windowMs: 60_000 })) {
    return errorResponse('Too many requests', 429);
  }

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return errorResponse('Unauthorized', 401);

  if (!API_KEY) return errorResponse('Places API not configured', 503);

  if (auth.userId && rateLimited(auth.userId)) {
    return errorResponse('Too many requests', 429);
  }

  try {
    const { placeId, refreshPhoto = false } = await req.json();

    if (!placeId || typeof placeId !== 'string') {
      return errorResponse('placeId is required');
    }

    // Basic validation: place IDs are alphanumeric with hyphens/underscores
    if (!/^[A-Za-z0-9_-]+$/.test(placeId)) {
      return errorResponse('Invalid placeId format');
    }

    // ---------- DB cache (server-side) ---------------------------------------
    // Try public.spots before calling Google. Catches spots saved by other
    // users, previously resolved-but-not-saved spots, and clients that
    // failed fetchSpots on startup. Each DB hit saves $20/1k.
    const dbRow = await lookupSpotInDb(placeId);
    // Normal imports keep using the free DB cache. Photo recovery explicitly
    // bypasses only rows whose permanent photo is missing, allowing the client
    // to reacquire Google's photo resource name without repeating text search.
    if (dbRow && (!refreshPhoto || dbRow.photo_path)) {
      return jsonResponse({ place: dbRowToPlace(dbRow) });
    }

    // ---------- Google Places Details ----------------------------------------
    // Enterprise ($20/1k), or IDs Only ($0) for photo recovery.
    // languageCode=ja so Japanese places come back with their real Japanese
    // names (matches places-search). Non-Japanese places keep Google's default.
    const res = await fetch(`${BASE}/places/${placeId}?languageCode=ja`, {
      headers: {
        'X-Goog-Api-Key': API_KEY,
        'X-Goog-FieldMask': refreshPhoto ? PHOTO_ONLY_FIELDS : DETAIL_FIELDS,
      },
    });

    if (!res.ok) {
      console.error('Places Details error:', res.status, await res.text());
      return jsonResponse({ place: null });
    }

    const p: any = await res.json();

    if (refreshPhoto && dbRow) {
      return jsonResponse({
        place: { ...dbRowToPlace(dbRow), photoName: p.photos?.[0]?.name ?? null, servedFrom: 'google' },
      });
    }

    // Map to our shape (strip raw Google response, return only what client needs)
    const place = {
      placeId: p.id ?? '',
      name: p.displayName?.text ?? '',
      address: p.formattedAddress ?? '',
      latitude: p.location?.latitude ?? 0,
      longitude: p.location?.longitude ?? 0,
      primaryType: p.primaryType ?? null,
      primaryTypeDisplay: p.primaryTypeDisplayName?.text ?? null,
      types: p.types ?? [],
      rating: p.rating ?? null,
      userRatingCount: p.userRatingCount ?? null,
      businessStatus: p.businessStatus ?? null,
      photoName: p.photos?.[0]?.name ?? null,
      phone: p.internationalPhoneNumber ?? null,
      website: p.websiteUri ?? null,
      googleMapsUri: p.googleMapsUri ?? null,
      openingHours: p.regularOpeningHours?.weekdayDescriptions ?? null,
      priceLevel: p.priceLevel ?? null,
      servedFrom: 'google' as const,
    };

    return jsonResponse({ place });
  } catch (e) {
    console.error('places-details error:', e);
    return errorResponse('Internal error', 500);
  }
});
