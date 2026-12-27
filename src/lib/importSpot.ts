// Save flow engine: paste a URL / text / query -> resolve via Google Places API.
//
// Cost-optimised pipeline:
//   1. Extract place name (oEmbed + Gemini Flash)
//   2. searchByText IDs-Only ($0) → place_id
//   3. DB lookup by place_id ($0) — hit = done
//   4. fetchPlaceDetails Enterprise ($20/1k) — only for genuinely new spots
//
// When API keys are absent, falls back to demo data for development.

import { type Category, type Spot, categoryFromTypes, dwellForCategory, dwellMinutes, emojiFor, parseOpeningHours } from '../data/spots';
import { type PlaceDetails, fetchPlaceDetails, getPhotoUrl, searchByTextIdsResult } from './googlePlaces';
import { spotPhotoUrl } from './supabase';

export type ImportSource = 'instagram' | 'tiktok' | 'link';

// A resolved place plus the bits the confirmation card needs.
// primaryType/types preserve the original Google Places type info for DB storage.
export type Candidate = Spot & {
  address: string;
  confidence: number;
  // Original Google Places metadata, carried through to DB persistence
  // (see SpotInsertMeta in data/spots.ts).
  primaryType?: string | null;
  types?: string[] | null;
  primaryTypeDisplay?: string | null;
  businessStatus?: string | null;
  userRatingCount?: number | null;
  priceLevel?: string | null;
  googleMapsUri?: string | null;
  // Caption from the source post (first ~120 chars), carried to spot_saves.source_title.
  sourceTitle?: string;
};

export type AnalyzeResult =
  | {
      status: 'found';
      source: ImportSource;
      candidate: Candidate;
      alternatives: Candidate[];
      autoConfirm: boolean;
    }
  | {
      status: 'ambiguous';
      source: ImportSource;
      candidate: Candidate;
      alternatives: Candidate[];
      autoConfirm: false;
    }
  | {
      status: 'none';
      source: ImportSource;
      message: string;
    };

// Result of the multi-candidate flows (notes / search / screenshots). Lets the
// UI tell a genuine "0 places found" (`ok`, empty candidates) apart from a
// service/network failure (`error`, with an i18n message key).
export type MultiResult =
  | { status: 'ok'; candidates: Candidate[] }
  | { status: 'error'; message: string };

// DB lookup function — passed in from AppStore (avoids circular import).
export type SpotLookup = (placeId: string) => Spot | undefined;

// ---------- config -----------------------------------------------------------

import { getAccessToken } from '../store/AuthStore';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const HAS_BACKEND = !!SUPABASE_URL;

const fnUrl = (name: string) => `${SUPABASE_URL}/functions/v1/${name}`;
async function fnHeaders(): Promise<Record<string, string>> {
  const token = await getAccessToken();
  return { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
}

// ---------- helpers ----------------------------------------------------------

export function detectSource(url: string): ImportSource {
  const u = url.toLowerCase();
  if (u.includes('instagram') || u.includes('instagr.am')) return 'instagram';
  if (u.includes('tiktok')) return 'tiktok';
  return 'link';
}

// Extract area from an address.
// JP-style: neighborhood after 市/区/町/村 (full-width digits included — Google
// returns e.g. 西湯浦１４５２). Fallbacks: ward/city token, then the second
// comma segment with postal codes / country names stripped.
function extractArea(address: string): string {
  const m = address.match(/[都道府県].+?[市区町村郡](.+?)[\d０-９]/);
  if (m) return m[1].trim();
  const m2 = address.match(/[都道府県]\s*(.{1,12}?[市区町村])/);
  if (m2) return m2[1].trim();
  const parts = address
    .replace(/〒\s*\d{3}[-‐]?\d{4}/g, '')
    .split(/[、,]/)
    .map((s) => s.trim())
    .filter((s) => s && !/^[\d\s\-‐]+$/.test(s) && s !== '日本' && !/^japan$/i.test(s));
  return parts.length > 1 ? parts[1] : (parts[0] ?? address).slice(0, 12);
}

// Convert PlaceDetails (from fetchPlaceDetails) → Candidate
function placeToCandidate(p: PlaceDetails, source: ImportSource, confidence: number): Candidate {
  const category = categoryFromTypes(p.primaryType, p.types);
  return {
    id: p.placeId,
    name: p.name, // NAME POLICY: displayName.text verbatim
    category,
    emoji: emojiFor(category),
    rating: p.rating ?? 0,
    area: extractArea(p.address),
    latitude: p.latitude,
    longitude: p.longitude,
    savedFrom: source,
    dwell: dwellMinutes(p.primaryType, p.types),
    // DB-cached details carry photoPath (public storage URL, $0) instead of a
    // Google photoName (authenticated proxy → Photo SKU).
    photoUrl: p.photoName
      ? getPhotoUrl(p.photoName)
      : p.photoPath
        ? spotPhotoUrl(p.photoPath)
        : undefined,
    hours: p.openingHours?.join('\n'),
    openingHours: p.openingHours ? parseOpeningHours(p.openingHours) : undefined,
    website: p.website ? p.website.replace(/^https?:\/\//, '').replace(/\/$/, '') : undefined,
    phone: p.phone ?? undefined,
    saveCount: 0,
    userRatingCount: p.userRatingCount ?? 0,
    address: p.address,
    confidence,
    primaryType: p.primaryType ?? undefined,
    types: p.types ?? undefined,
    primaryTypeDisplay: p.primaryTypeDisplay,
    businessStatus: p.businessStatus,
    priceLevel: p.priceLevel,
    googleMapsUri: p.googleMapsUri,
  };
}

// Convert existing DB Spot → Candidate (no API call needed)
function spotToCandidate(s: Spot, source: ImportSource, confidence: number, address?: string): Candidate {
  return {
    ...s,
    address: address ?? s.area ?? '',
    confidence,
  };
}

// ---------- resolve: place_id → Candidate (DB first, then Details) -----------

async function resolveId(
  placeId: string,
  lookup: SpotLookup,
  source: ImportSource,
  confidence: number,
): Promise<Candidate | null> {
  // DB hit → $0
  const existing = lookup(placeId);
  if (existing) return spotToCandidate(existing, source, confidence);

  // DB miss → fetchPlaceDetails (Enterprise $20/1k)
  const details = await fetchPlaceDetails(placeId);
  if (!details) return null;
  // Drop permanently-closed places — don't surface them as save candidates.
  if (details.businessStatus === 'CLOSED_PERMANENTLY') return null;
  return placeToCandidate(details, source, confidence);
}

// Resolve multiple place_ids, return Candidates in order. Each DB miss is a
// billed Details call, so callers that won't show the rest pass `isEnough` to
// stop as soon as one candidate settles the answer.
async function resolveIds(
  placeIds: string[],
  lookup: SpotLookup,
  source: ImportSource,
  baseConfidence: number,
  isEnough?: (candidate: Candidate) => boolean,
): Promise<Candidate[]> {
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  let failure: unknown;
  for (let i = 0; i < placeIds.length; i++) {
    const id = placeIds[i];
    if (seen.has(id)) continue;
    seen.add(id);
    let c: Candidate | null;
    try {
      c = await resolveId(id, lookup, source, baseConfidence - i * 0.05);
    } catch (error) {
      failure = error;
      continue;
    }
    if (!c) continue;
    candidates.push(c);
    if (isEnough?.(c)) break;
  }
  // Partial results are still useful; nothing at all because of a failure is not
  // the same as "no such place".
  if (!candidates.length && failure) throw failure;
  return candidates;
}

// ---------- oEmbed caption extraction ----------------------------------------

// These fetchers resolve null when the post itself has no usable caption, and
// throw when it could not be reached (offline / timeout) so the link is retried.
const OEMBED_TIMEOUT = 8_000;

async function fetchTikTokCaption(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OEMBED_TIMEOUT);
  try {
    const res = await fetch(`https://www.tiktok.com/oembed?url=${encodeURIComponent(url)}`, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data?.title || null;
  } finally {
    clearTimeout(timer);
  }
}

// Extract content from an og: meta tag. Attribute order can vary (content may
// appear before property), so we parse both orders.
function parseOgMeta(html: string, property: string): string | null {
  // Match <meta property="og:xxx" content="..."> or <meta content="..." property="og:xxx">
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${escaped}["'][^>]+content=["']([^"']*)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${escaped}["']`, 'i'),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m) return decodeHtmlEntities(m[1]);
  }
  return null;
}

// Decode HTML entities so caption text is usable as a search query. Instagram
// encodes non-ASCII as numeric refs (e.g. &#xe7; → ç, &#064; → @), so decode
// those generically in addition to the common named entities.
function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

async function fetchInstagramCaption(url: string): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OEMBED_TIMEOUT);
  try {
    // facebookexternalhit UA reliably receives link-preview HTML with og: meta
    // tags without requiring a login token, unlike the deprecated oEmbed endpoint.
    const res = await fetch(url, {
      headers: { 'User-Agent': 'facebookexternalhit/1.1' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const html = await res.text();

    const title = parseOgMeta(html, 'og:title');
    const description = parseOgMeta(html, 'og:description');

    if (title || description) {
      return [title, description].filter(Boolean).join('\n');
    }

    // Fallback: try <meta name="description">
    const nameDesc = html.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']*)["']/i)
      ?? html.match(/<meta[^>]+content=["']([^"']*)["'][^>]+name=["']description["']/i);
    if (nameDesc) return decodeHtmlEntities(nameDesc[1]);

    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchCaption(url: string, source: ImportSource): Promise<string | null> {
  if (source === 'tiktok') return fetchTikTokCaption(url);
  if (source === 'instagram') return fetchInstagramCaption(url);
  return null;
}

// ---------- Gemini: place name extraction (via Edge Function) ----------------

async function extractPlaceNames(caption: string): Promise<string[]> {
  if (!HAS_BACKEND || !caption.trim()) return [];

  try {
    const res = await fetch(fnUrl('gemini-extract'), {
      method: 'POST',
      headers: await fnHeaders(),
      body: JSON.stringify({ caption }),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return data.names ?? [];
  } catch {
    return [];
  }
}

// ---------- Gemini Vision: image → place names (via Edge Function) -----------

async function extractPlaceNamesFromImage(imageUri: string): Promise<string[]> {
  if (!HAS_BACKEND) return [];

  // Convert image to base64 on client, send to Edge Function
  let base64: string;
  let mimeType = 'image/jpeg';
  try {
    // Resize image before base64 conversion to avoid memory issues
    const { manipulateAsync, SaveFormat } = await import('expo-image-manipulator');
    const manipulated = await manipulateAsync(
      imageUri,
      [{ resize: { width: 1024 } }],
      { compress: 0.7, format: SaveFormat.JPEG },
    );
    const resizedUri = manipulated.uri;
    mimeType = 'image/jpeg';

    const res = await fetch(resizedUri);
    const blob = await res.blob();

    const buffer = await new Response(blob).arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const CHUNK = 8192;
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += CHUNK) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
    }
    base64 = btoa(chunks.join(''));
  } catch {
    return [];
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(fnUrl('gemini-extract-image'), {
      method: 'POST',
      headers: await fnHeaders(),
      body: JSON.stringify({ base64, mimeType }),
      signal: controller.signal,
    });
    if (!res.ok) return [];
    const data = await res.json();
    return data.names ?? [];
  } catch {
    return [];
  } finally {
    clearTimeout(timeout);
  }
}

// ---------- demo fallback (no API key) ---------------------------------------

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function hash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}

type DemoSpot = {
  id: string; name: string; category: Category; area: string;
  latitude: number; longitude: number; address: string; rating: number;
};

const DEMO_POOL: DemoSpot[] = [
  { id: 'demo_bluebottle_aoyama', name: 'Blue Bottle Coffee 青山カフェ', category: 'Cafe', area: '青山', latitude: 35.6677, longitude: 139.7126, address: '東京都港区南青山3-13-14', rating: 4.4 },
  { id: 'demo_nezu_museum', name: '根津美術館', category: 'Sight', area: '南青山', latitude: 35.6625, longitude: 139.7174, address: '東京都港区南青山6-5-1', rating: 4.5 },
  { id: 'demo_afuri_ebisu', name: 'AFURI 恵比寿', category: 'Food', area: '恵比寿', latitude: 35.6469, longitude: 139.71, address: '東京都渋谷区恵比寿1-1-7', rating: 4.2 },
  { id: 'demo_teamlab_planets', name: 'チームラボプラネッツ TOKYO', category: 'Sight', area: '豊洲', latitude: 35.6486, longitude: 139.7903, address: '東京都江東区豊洲6-1-16', rating: 4.3 },
  { id: 'demo_shibuya_sky', name: 'SHIBUYA SKY', category: 'Sight', area: '渋谷', latitude: 35.6585, longitude: 139.7019, address: '東京都渋谷区渋谷2-24-12', rating: 4.5 },
];

function demoCandidate(d: DemoSpot, source: ImportSource, confidence: number): Candidate {
  return {
    id: d.id, name: d.name, category: d.category, emoji: emojiFor(d.category),
    rating: d.rating, area: d.area, latitude: d.latitude, longitude: d.longitude,
    savedFrom: source,
    dwell: dwellForCategory(d.category), address: d.address, confidence,
    saveCount: 0, userRatingCount: 0,
  };
}

// ---------- public API -------------------------------------------------------

// `alternatives: false` is for callers that save the top candidate without ever
// showing a chooser (the share queue).
export async function analyzeUrl(
  url: string,
  lookup: SpotLookup,
  options: { alternatives?: boolean } = {},
): Promise<AnalyzeResult> {
  const source = detectSource(url);

  if (!HAS_BACKEND) {
    if (!__DEV__) {
      // Production build without backend URL — refuse to return demo data.
      return { status: 'none', source, message: 'import.error.noBackend' };
    }
    await delay(900 + (hash(url) % 500));
    const idx = hash(url) % DEMO_POOL.length;
    return {
      status: 'found', source,
      candidate: demoCandidate(DEMO_POOL[idx], source, 0.85),
      alternatives: [], autoConfirm: false,
    };
  }

  // Stage 1: Extract caption from SNS post
  let caption: string | null;
  try {
    caption = await fetchCaption(url, source);
  } catch {
    return { status: 'none', source, message: 'import.error.network' };
  }

  // Stage 2: Extract place names from caption using Gemini
  let placeNames: string[] = [];
  if (caption) {
    placeNames = await extractPlaceNames(caption);
  }

  // Stage 3: Build search query — no caption AND no place names means we have
  // nothing meaningful to send to Places. Return early instead of sending a
  // garbage hostname-derived query that produces unrelated results.
  if (!caption && placeNames.length === 0) {
    return { status: 'none', source, message: 'import.error.noPlace' };
  }

  let query: string;
  if (placeNames.length > 0) {
    query = placeNames[0];
  } else {
    // caption exists but Gemini returned no names — use caption text directly
    query = caption!.slice(0, 100);
  }

  // Stage 4: searchByText IDs-Only ($0). Distinguish a service/network failure
  // from a genuine "no place found" so the UI can message them differently.
  const search = await searchByTextIdsResult(query, 3);
  if (!search.ok) {
    return { status: 'none', source, message: 'import.error.network' };
  }
  if (!search.placeIds.length) {
    return { status: 'none', source, message: 'import.error.noPlace' };
  }

  // Stage 5: Resolve place_ids → Candidates (DB first, then Details).
  // Permanently-closed places are filtered out inside resolveId.
  const fromCaption = placeNames.length > 0;
  const autoConfirms = (c: Candidate) => fromCaption && c.confidence >= 0.9;
  let candidates: Candidate[];
  try {
    candidates = await resolveIds(
      search.placeIds, lookup, source, fromCaption ? 0.95 : 0.7,
      (c) => options.alternatives === false || autoConfirms(c),
    );
  } catch {
    return { status: 'none', source, message: 'import.error.network' };
  }
  if (!candidates.length) {
    return { status: 'none', source, message: 'import.error.noDetails' };
  }

  // Attach the raw caption (first line, max 120 chars) as sourceTitle so it
  // gets persisted in spot_saves.source_title for the sources feed.
  if (caption) {
    const firstLine = caption.split('\n')[0].slice(0, 120);
    for (const c of candidates) c.sourceTitle = firstLine;
  }

  const main = candidates[0];
  const alts = candidates.slice(1);

  if (fromCaption) {
    return {
      status: 'found', source,
      candidate: main,
      alternatives: alts,
      autoConfirm: autoConfirms(main),
    };
  }

  return {
    status: 'found', source,
    candidate: main,
    alternatives: alts,
    autoConfirm: false,
  };
}

// Search Location: Google Places text search → ranked candidates.
export async function searchPlaces(query: string, lookup: SpotLookup): Promise<MultiResult> {
  if (query.trim().length < 2) return { status: 'ok', candidates: [] };

  if (!HAS_BACKEND) {
    if (!__DEV__) return { status: 'ok', candidates: [] };
    await delay(500 + (hash(query) % 300));
    return { status: 'ok', candidates: DEMO_POOL.slice(0, 4).map((d, i) => demoCandidate(d, 'link', 0.9 - i * 0.08)) };
  }

  const search = await searchByTextIdsResult(query, 5);
  if (!search.ok) return { status: 'error', message: 'import.error.network' };
  try {
    return { status: 'ok', candidates: await resolveIds(search.placeIds, lookup, 'link', 0.95) };
  } catch {
    return { status: 'error', message: 'import.error.network' };
  }
}

// Notes: paste free-text (names, lists, headers+names, comma-separated, etc.)
// → Gemini extracts structured place names → Places search.
export async function analyzeText(text: string, lookup: SpotLookup): Promise<MultiResult> {
  if (text.trim().length < 3) return { status: 'ok', candidates: [] };

  if (!HAS_BACKEND) {
    if (!__DEV__) return { status: 'ok', candidates: [] };
    await delay(800 + (hash(text) % 400));
    const n = 2 + (hash(text) % 2);
    return { status: 'ok', candidates: DEMO_POOL.slice(0, n).map((d, i) => demoCandidate(d, 'link', 0.8 - i * 0.05)) };
  }

  // Use Gemini to extract place names from any text format:
  // - "AFURI\nブルーボトル" (one per line)
  // - "恵比寿カフェ\nAFURI\nブルーボトル" (category header + names)
  // - "AFURI、ブルーボトル、根津美術館" (comma-separated)
  // - "AFURIブルーボトル根津美術館" (no delimiter)
  const placeNames = await extractPlaceNames(text);

  // Fallback: if Gemini returns nothing, split by lines as last resort (capped
  // to 5 to avoid runaway Places API calls on long pasted text).
  const names = placeNames.length > 0
    ? placeNames
    : text.split(/[\n,、]/).map(l => l.trim()).filter(l => l.length >= 2).slice(0, 5);

  if (!names.length) return { status: 'ok', candidates: [] };

  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  let anyNetworkError = false;

  for (const name of names) {
    const search = await searchByTextIdsResult(name, 1);
    if (!search.ok) { anyNetworkError = true; continue; }
    const pid = search.placeIds[0];
    if (pid && !seen.has(pid)) {
      seen.add(pid);
      try {
        const c = await resolveId(pid, lookup, 'link', 0.85);
        if (c) candidates.push(c);
      } catch {
        anyNetworkError = true;
      }
    }
  }
  // Only surface a network error when it left us with nothing; partial results
  // are still worth showing.
  if (!candidates.length && anyNetworkError) return { status: 'error', message: 'import.error.network' };
  return { status: 'ok', candidates };
}

// Screenshots: extract places from image using Gemini Vision → Places search.
export async function analyzeImage(uri: string, lookup: SpotLookup): Promise<MultiResult> {
  if (!HAS_BACKEND) {
    if (!__DEV__) return { status: 'ok', candidates: [] };
    await delay(1100 + (hash(uri) % 500));
    const n = 1 + (hash(uri) % Math.min(2, DEMO_POOL.length));
    return { status: 'ok', candidates: DEMO_POOL.slice(0, n).map((d, i) => demoCandidate(d, 'link', 0.78 - i * 0.05)) };
  }

  const placeNames = await extractPlaceNamesFromImage(uri);
  if (!placeNames.length) return { status: 'ok', candidates: [] };

  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  let anyNetworkError = false;

  const isAdministrativeCandidate = (candidate: Candidate): boolean => {
    const types = new Set(
      [candidate.primaryType, ...(candidate.types ?? [])]
        .filter((type): type is string => typeof type === 'string'),
    );
    if (types.size === 0) return false;

    // Administrative results contain only political/geographic types. A real
    // venue can also carry one of these labels, so keep it whenever Places
    // supplies a venue type such as establishment or point_of_interest.
    const administrativeTypes = new Set([
      'country',
      'locality',
      'political',
      'postal_code',
      'sublocality',
      'sublocality_level_1',
      'sublocality_level_2',
      'sublocality_level_3',
      'sublocality_level_4',
      'sublocality_level_5',
    ]);
    return [...types].every(
      (type) => administrativeTypes.has(type) || type.startsWith('administrative_area_level_'),
    );
  };

  for (const name of placeNames) {
    const search = await searchByTextIdsResult(name, 1);
    if (!search.ok) { anyNetworkError = true; continue; }
    const pid = search.placeIds[0];
    if (pid && !seen.has(pid)) {
      seen.add(pid);
      try {
        const c = await resolveId(pid, lookup, 'link', 0.8);
        if (c && !isAdministrativeCandidate(c)) candidates.push(c);
      } catch {
        anyNetworkError = true;
      }
    }
  }
  if (!candidates.length && anyNetworkError) return { status: 'error', message: 'import.error.network' };
  return { status: 'ok', candidates };
}
