// Edge Function: Google Places Photo proxy
// Streams the photo through so the API key never reaches the client.
// Usage: GET /places-photo?name=places/xxx/photos/yyy&w=800

import { corsHeaders, corsResponse, errorResponse, ipRateLimited, verifyAuth } from '../_shared/cors.ts';

const API_KEY = Deno.env.get('GOOGLE_PLACES_API_KEY') ?? '';
const BASE = 'https://places.googleapis.com/v1';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  if (ipRateLimited(req, { max: 120, windowMs: 60_000 })) {
    return errorResponse('Too many requests', 429);
  }

  // Require an authenticated JWT. The client (expo-image) must pass the token
  // via source.headers: { Authorization: `Bearer <token>` }.
  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return errorResponse('Unauthorized', 401);

  if (!API_KEY) return errorResponse('Places API not configured', 503);

  try {
    const url = new URL(req.url);
    const photoName = url.searchParams.get('name');
    const maxWidth = Math.min(Math.max(100, Number(url.searchParams.get('w')) || 800), 1600);

    if (!photoName || !photoName.startsWith('places/')) {
      return errorResponse('Invalid photo name');
    }

    // Validate photo name format: places/{id}/photos/{photoId}
    if (!/^places\/[A-Za-z0-9_-]+\/photos\/[A-Za-z0-9_-]+$/.test(photoName)) {
      return errorResponse('Invalid photo name format');
    }

    const photoUrl = `${BASE}/${photoName}/media?maxWidthPx=${maxWidth}&key=${API_KEY}`;
    const res = await fetch(photoUrl, { redirect: 'follow' });

    if (!res.ok) {
      return new Response(null, { status: 404, headers: corsHeaders });
    }

    const contentType = res.headers.get('content-type') ?? 'image/jpeg';
    const body = await res.arrayBuffer();

    return new Response(body, {
      status: 200,
      headers: {
        ...corsHeaders,
        'Content-Type': contentType,
        'Cache-Control': 'public, max-age=86400',
      },
    });
  } catch (e) {
    console.error('places-photo error:', e);
    return errorResponse('Internal error', 500);
  }
});
