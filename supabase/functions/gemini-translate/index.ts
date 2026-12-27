// Edge Function: Gemini Flash — translate place names to English.
// Batch translates an array of names in a single request.

import { corsResponse, errorResponse, ipRateLimited, jsonResponse, verifyAuth } from '../_shared/cors.ts';

const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

const SYSTEM_PROMPT = `You MUST translate Japanese place names into English. Every single name must be converted to romaji or its well-known English name. Never return Japanese characters.

RULES:
- Input: JSON array of Japanese place names
- Output: JSON array of English/romaji names, same length and order
- 浅草寺 → "Senso-ji Temple"
- 東京スカイツリー → "Tokyo Skytree"
- 渋谷スクランブル交差点 → "Shibuya Scramble Crossing"
- 中目黒 → "Nakameguro"
- 新宿御苑 → "Shinjuku Gyoen"
- 東京タワー → "Tokyo Tower"
- AFURI 恵比寿 → "AFURI Ebisu"
- If already in English, keep as-is
- NEVER return Japanese/Chinese characters in output`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  if (ipRateLimited(req, { max: 20, windowMs: 60_000 })) {
    return errorResponse('Too many requests', 429);
  }

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return errorResponse('Unauthorized', 401);

  if (!GEMINI_KEY) return jsonResponse({ translated: [] });

  try {
    const { names } = await req.json();

    if (!Array.isArray(names) || names.length === 0) {
      return jsonResponse({ translated: [] });
    }

    // Limit batch size
    const batch = names.slice(0, 20);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);

    const res = await fetch(`${GEMINI_URL}?key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        system_instruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: 'user', parts: [{ text: `Translate these Japanese place names to English. Return ONLY a JSON array of English strings:\n${JSON.stringify(batch)}` }] }],
        generationConfig: {
          temperature: 0,
          maxOutputTokens: 1024,
          // Thinking tokens are billed and count against maxOutputTokens, so
          // leaving it on can also truncate the JSON.
          thinkingConfig: { thinkingBudget: 0 },
        },
      }),
    });

    clearTimeout(timer);

    if (!res.ok) {
      // Do not leak the upstream error body to the client. Fall back to the
      // original names so the caller's hasJapanese() guard drops them.
      console.error('gemini-translate upstream error:', res.status, await res.text());
      return jsonResponse({ translated: batch });
    }

    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '[]';

    // Strip markdown code fences if present
    const cleaned = text.replace(/^```json?\s*/i, '').replace(/\s*```$/i, '').trim();

    let translated: string[];
    try {
      translated = JSON.parse(cleaned);
      if (!Array.isArray(translated)) translated = batch;
    } catch {
      // Unparseable model output — fall back to the original names (no leak).
      return jsonResponse({ translated: batch });
    }

    return jsonResponse({ translated });
  } catch {
    return jsonResponse({ translated: [] });
  }
});
