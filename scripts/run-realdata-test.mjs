// Real-data engine test runner.
//
//   node scripts/run-realdata-test.mjs
//
// 1. Fetches all spots from Supabase REST API → /tmp/spots_dump.json
// 2. Maps rows → Spot (same as the app's rowToSpot)
// 3. Runs the real-data test suite (invariants + plausibility + samples)

import { register } from 'node:module';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Manual .env loader (no dotenv dependency)
const envPath = resolve(__dirname, '..', '.env');
try {
  const envContent = readFileSync(envPath, 'utf-8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx < 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const val = trimmed.slice(eqIdx + 1).trim();
    if (!process.env[key]) process.env[key] = val;
  }
} catch { /* .env not found — rely on existing env vars */ }

// Register stub loader for react-native / supabase / identity stubs
register('./stub-loader.mjs', import.meta.url);

// ── Fetch spots from Supabase REST ──────────────────────────────────────────

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL;
const SUPABASE_ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON) {
  console.error('Missing EXPO_PUBLIC_SUPABASE_URL or EXPO_PUBLIC_SUPABASE_ANON_KEY in .env');
  process.exit(1);
}

console.log('Fetching spots from Supabase...');
const res = await fetch(`${SUPABASE_URL}/rest/v1/spots?select=*`, {
  headers: {
    apikey: SUPABASE_ANON,
    Authorization: `Bearer ${SUPABASE_ANON}`,
  },
});

if (!res.ok) {
  console.error(`Supabase fetch failed: ${res.status} ${res.statusText}`);
  const body = await res.text();
  console.error(body);
  process.exit(1);
}

const rows = await res.json();
console.log(`Fetched ${rows.length} spot rows from Supabase.`);
writeFileSync('/tmp/spots_dump.json', JSON.stringify(rows, null, 2));
console.log('Saved to /tmp/spots_dump.json');

// ── Map rows → Spot (mirrors src/data/spots.ts rowToSpot) ───────────────────

const { categoryFromTypes, dwellMinutes, parseOpeningHours, emojiFor } =
  await import('../src/data/spots.ts');

function rowToSpot(r) {
  const category = categoryFromTypes(r.primary_type, r.types);
  return {
    id: r.place_id,
    name: r.name ?? '',
    nameEn: r.name_en ?? undefined,
    areaEn: r.area_en ?? undefined,
    category,
    emoji: emojiFor(category),
    rating: r.rating ?? 0,
    area: (r.area ?? '').trim() || 'Other',
    address: r.address ?? undefined,
    latitude: r.lat ?? 0,
    longitude: r.lng ?? 0,
    savedFrom: 'link',
    hours: r.opening_hours?.length ? r.opening_hours.join('\n') : undefined,
    website: r.website
      ? r.website.replace(/^https?:\/\//, '').replace(/\/$/, '')
      : undefined,
    phone: r.phone ?? undefined,
    photoUrl: undefined, // skip photo URL for test
    dwell: dwellMinutes(r.primary_type, r.types),
    openingHours: r.opening_hours?.length
      ? parseOpeningHours(r.opening_hours)
      : undefined,
    saveCount: r.save_count ?? 0,
    userRatingCount: r.user_rating_count ?? 0,
    primaryType: r.primary_type ?? undefined,
    types: r.types ?? undefined,
  };
}

const allSpots = rows.map(rowToSpot);
console.log(`Mapped ${allSpots.length} spots.`);

// ── Run the test ────────────────────────────────────────────────────────────

const { runRealDataTest } = await import('./engine-realdata-test.ts');
await runRealDataTest(allSpots);
