// Edge Function: Gemini Vision — extract place names from an image.
// Accepts base64-encoded image data. Keeps the Gemini API key server-side.

import { corsResponse, errorResponse, jsonResponse, verifyAuth } from '../_shared/cors.ts';

const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

const SYSTEM_PROMPT = `You are a place-name extractor for travel photos and screenshots. Look at this image and identify any real, visitable places shown or mentioned.

RULES:
- Return ONLY a JSON array of place name strings
- If you see text (menu, sign, receipt, map screenshot), extract place names from it
- If you recognize a landmark, return its name
- NEVER return countries, prefectures, provinces, states, cities, wards, towns,
  villages, municipalities, districts, neighborhoods, or other administrative
  area labels. For example, exclude "東京都", "板橋区", "横浜市", and "Japan"
- On map screenshots, return only specific visitable venues or landmarks such
  as museums, temples, parks, restaurants, hotels, stations, and attractions
- If it's a food/cafe photo with no identifiable place, return []
- Maximum 5 place names
- Return [] if you cannot identify any specific place`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return errorResponse('Unauthorized', 401);

  if (!GEMINI_KEY) return jsonResponse({ names: [] });

  try {
    const { base64, mimeType = 'image/jpeg' } = await req.json();

    if (!base64 || typeof base64 !== 'string') {
      return errorResponse('base64 image data is required');
    }

    // Limit image size (~5MB base64 ≈ 3.75MB binary)
    if (base64.length > 7_000_000) {
      return errorResponse('Image too large (max ~5MB)');
    }

    const allowedMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    const safeMime = allowedMimes.includes(mimeType) ? mimeType : 'image/jpeg';

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);

    const res = await fetch(`${GEMINI_URL}?key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        contents: [{
          role: 'user',
          parts: [
            { inlineData: { mimeType: safeMime, data: base64 } },
            { text: 'What places are shown or mentioned in this image?' },
          ],
        }],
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

    const isAdministrativeLabel = (name: string) => {
      const compact = name.trim();
      return /^(?:東京都|北海道|大阪府|京都府|.{1,7}[都道府県]|.{1,6}[市区町村])$/u.test(compact)
        || /\b(?:city|ward|prefecture|province|state|country|district|municipality|town|village)\b$/i.test(compact);
    };

    const valid = names
      .filter((n): n is string => typeof n === 'string' && n.length > 0)
      .filter((name) => !isAdministrativeLabel(name))
      .slice(0, 5);

    return jsonResponse({ names: valid });
  } catch (e) {
    console.error('gemini-extract-image error:', e);
    return jsonResponse({ names: [] });
  }
});
