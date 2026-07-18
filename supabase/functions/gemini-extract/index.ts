// Edge Function: Gemini Flash — extract place names from caption text.
// Keeps the Gemini API key server-side.

import { corsResponse, errorResponse, ipRateLimited, jsonResponse, verifyAuth } from '../_shared/cors.ts';

const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

const SYSTEM_PROMPT = `You are a place-name extractor. Given a social media caption, extract the name(s) of real, visitable places (restaurants, cafes, attractions, shops, etc.).

RULES:
- Return ONLY a JSON array of place name strings, e.g. ["AFURI 恵比寿", "渋谷スクランブル交差点"]
- Use the exact name as written in the caption (don't translate or normalize)
- If the caption mentions a city/area but no specific place, return an empty array
- If hashtags contain a place name, include it
- Ignore generic words like "カフェ巡り", "東京旅行", brand names without location
- Maximum 5 place names
- If no place can be identified, return []`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  if (ipRateLimited(req, { max: 20, windowMs: 60_000 })) {
    return errorResponse('Too many requests', 429);
  }

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return errorResponse('Unauthorized', 401);

  if (!GEMINI_KEY) return jsonResponse({ names: [] });

  try {
    const { caption } = await req.json();

    if (!caption || typeof caption !== 'string' || caption.trim().length < 2) {
      return jsonResponse({ names: [] });
    }

    // Truncate to prevent abuse
    const safeCaption = caption.trim().slice(0, 2000);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    const res = await fetch(`${GEMINI_URL}?key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: safeCaption }] }],
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        generationConfig: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'ARRAY',
            items: { type: 'STRING' },
          },
        },
      }),
    });

    clearTimeout(timer);
    if (!res.ok) return jsonResponse({ names: [] });

    const data = await res.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) return jsonResponse({ names: [] });

    const names: unknown = JSON.parse(text);
    if (!Array.isArray(names)) return jsonResponse({ names: [] });

    const valid = names
      .filter((n): n is string => typeof n === 'string' && n.length > 0)
      .slice(0, 5);

    return jsonResponse({ names: valid });
  } catch (e) {
    console.error('gemini-extract error:', e);
    return jsonResponse({ names: [] });
  }
});
