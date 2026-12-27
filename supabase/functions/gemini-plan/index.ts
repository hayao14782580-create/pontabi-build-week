// Edge Function: Gemini Flash — trip day-planning.
// Keeps the Gemini API key server-side.

import { corsResponse, errorResponse, ipRateLimited, jsonResponse, verifyAuth } from '../_shared/cors.ts';

const GEMINI_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const GEMINI_URL =
  'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent';

const SYSTEM_PROMPT = `You are a trip day-planner. Given a list of spots, travel times, and constraints, assign each spot to a day or to the candidates list.

RULES:
1. Each day's total time (sum of dwell + travel between consecutive spots) must not exceed the budget.
2. Distribute spots as evenly as possible across days. Aim for roughly equal total minutes per day.
3. Minimize total travel time by grouping geographically close spots on the same day.
4. Within each day, order spots in a logical visiting sequence:
   - Morning: Temple, Nature, Sight
   - Midday: Food, Cafe, Shop
   - Afternoon: Sight, Play, Wellness, Area
   - Evening: Food, Bar
5. Constraints are absolute:
   - "reserved": MUST appear on specified dayIndex, at approximately that time position.
   - "mustVisit": MUST appear in some day (never in candidates).
   - "closedDays": MUST NOT appear on specified dayIndex.
6. If a spot cannot fit without exceeding budget, place in "candidates".
7. Never place a mustVisit spot in candidates.
8. Avoid more than 3 spots of the same category in one day.
9. Travel between consecutive spots should not exceed 45 min. Prefer splitting across days.

OUTPUT: JSON with "days" (array of arrays of spot IDs, in visit order) and "candidates" (array of IDs that didn't fit). Every input ID must appear exactly once.`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  if (ipRateLimited(req, { max: 20, windowMs: 60_000 })) {
    return errorResponse('Too many requests', 429);
  }

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated') return errorResponse('Unauthorized', 401);

  if (!GEMINI_KEY) return errorResponse('Planner not configured', 503);

  try {
    const request = await req.json();

    // Basic validation
    if (!request || typeof request !== 'object') {
      return errorResponse('Invalid request body');
    }
    if (!request.numDays || !Array.isArray(request.spots) || !Array.isArray(request.distances)) {
      return errorResponse('numDays, spots, and distances are required');
    }
    // Limit input size
    if (request.spots.length > 50) {
      return errorResponse('Too many spots (max 50)');
    }
    if (request.numDays > 14) {
      return errorResponse('Too many days (max 14)');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25000);

    try {
      const res = await fetch(`${GEMINI_URL}?key=${GEMINI_KEY}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          contents: [
            { role: 'user', parts: [{ text: JSON.stringify(request) }] },
          ],
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          generationConfig: {
            temperature: 0,
            thinkingConfig: { thinkingBudget: 0 },
            responseMimeType: 'application/json',
            responseSchema: {
              type: 'OBJECT',
              properties: {
                days: {
                  type: 'ARRAY',
                  items: { type: 'ARRAY', items: { type: 'STRING' } },
                },
                candidates: {
                  type: 'ARRAY',
                  items: { type: 'STRING' },
                },
              },
              required: ['days', 'candidates'],
            },
          },
        }),
      });

      if (!res.ok) {
        // Log upstream detail server-side; return a generic error to the client.
        console.error('gemini-plan upstream error:', res.status, (await res.text()).slice(0, 500));
        return errorResponse(`gemini_api_${res.status}`, 502);
      }

      const json = await res.json();
      const text: string | undefined =
        json.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) {
        console.error('gemini-plan no text in response');
        return errorResponse('no_text', 502);
      }

      const result = JSON.parse(text);
      return jsonResponse(result);
    } finally {
      clearTimeout(timer);
    }
  } catch (e) {
    console.error('gemini-plan error:', String(e).slice(0, 300));
    return errorResponse('internal_error', 500);
  }
});
