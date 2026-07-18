// Edge Function: serves TikTok session cookies for search.
// Cookies are stored as environment variables (from disposable accounts).
// Returns one set of cookies per request (round-robin across accounts).

import { corsResponse, jsonResponse, verifyAuth } from '../_shared/cors.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return jsonResponse({ error: 'Unauthorized' }, 401);

  // Cookies stored as TIKTOK_COOKIES_0, TIKTOK_COOKIES_1, etc.
  // Each is a JSON string: {"sessionid":"...","sid_tt":"...","uid_tt":"...",etc}
  const cookies: string[] = [];
  for (let i = 0; i < 10; i++) {
    const raw = Deno.env.get(`TIKTOK_COOKIES_${i}`);
    if (raw) cookies.push(raw);
  }

  if (cookies.length === 0) {
    // Fallback: single env var TIKTOK_COOKIES
    const single = Deno.env.get('TIKTOK_COOKIES');
    if (single) cookies.push(single);
  }

  if (cookies.length === 0) {
    return jsonResponse({ cookies: null });
  }

  // Round-robin: pick based on current minute
  const idx = Math.floor(Date.now() / 60000) % cookies.length;
  const selected = cookies[idx];

  try {
    const parsed = JSON.parse(selected);
    return jsonResponse({ cookies: parsed });
  } catch {
    return jsonResponse({ cookies: null });
  }
});
