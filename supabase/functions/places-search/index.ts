// Edge Function: Google Places searchByText (IDs-Only SKU: $0)
// Proxies the request so the API key stays server-side.
// Verifies auth JWT before processing.

import { corsResponse, errorResponse, ipRateLimited, jsonResponse, verifyAuth } from '../_shared/cors.ts';

const API_KEY = Deno.env.get('GOOGLE_PLACES_API_KEY') ?? '';
const BASE = 'https://places.googleapis.com/v1';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  if (ipRateLimited(req, { max: 30, windowMs: 60_000 })) {
    return errorResponse('Too many requests', 429);
  }

  // Require an authenticated JWT (anonymous sign-in also yields 'authenticated').
  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return errorResponse('Unauthorized', 401);

  if (!API_KEY) return errorResponse('Places API not configured', 503);

  try {
    const { query, maxResults = 5 } = await req.json();

    if (!query || typeof query !== 'string' || query.trim().length < 1) {
      return errorResponse('query is required');
    }

    const safeMax = Math.min(Math.max(1, Number(maxResults) || 5), 10);

    const res = await fetch(`${BASE}/places:searchText`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': API_KEY,
        'X-Goog-FieldMask': 'places.id',
      },
      body: JSON.stringify({
        textQuery: query.trim().slice(0, 200),
        languageCode: 'ja',
        maxResultCount: safeMax,
      }),
    });

    if (!res.ok) {
      console.error('Places API error:', res.status, await res.text());
      // Only a rejected query means "no results". Quota, key and outage errors
      // must reach the client as a failure, or it reports "place not found".
      return res.status === 400 ? jsonResponse({ placeIds: [] }) : errorResponse('Places search failed', 502);
    }

    const data = await res.json();
    const placeIds = (data.places ?? [])
      .map((p: any) => p.id ?? '')
      .filter(Boolean);

    return jsonResponse({ placeIds });
  } catch (e) {
    console.error('places-search error:', e);
    return errorResponse('Internal error', 500);
  }
});
