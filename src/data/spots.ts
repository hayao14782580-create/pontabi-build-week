// Saved spots, loaded from Supabase (table `spots` + `spot-photos` bucket).
// The app shows only places the user has saved; this is the single source of
// truth, fetched once at startup by the store. Category/emoji are derived from
// the Google Places type so the pin/thumb system keeps working unchanged.

import { getUserId, nextSaveSeq } from '../lib/identity';
import { sbGet, sbInsert, sbInsertIgnore, sbPatch, spotPhotoUrl } from '../lib/supabase';

// Travel-save genres, derived from Google Places types. Split by *traveller
// intent* (what you go there to do), not by Google's admin taxonomy. "Sight"
// folds 名所/展望/アート/博物館 into one; temples, nature and play break out so
// the map isn't a wall of identical pins. "Area" holds non-point saves
// (districts / streets / scenic routes) which have no single building.
export type Category =
  | 'Cafe'
  | 'Food'
  | 'Bar'
  | 'Sight'
  | 'Temple'
  | 'Nature'
  | 'Shop'
  | 'Wellness'
  | 'Lodging'
  | 'Play'
  | 'Area'
  | 'Other';

/** Display name based on current language. Falls back to original name. */
export function spotDisplayName(spot: Spot, lang: string): string {
  if (lang !== 'ja' && spot.nameEn) return spot.nameEn;
  return spot.name;
}

export function spotDisplayArea(spot: Spot, lang: string): string {
  if (lang !== 'ja' && spot.areaEn) return spot.areaEn;
  return spot.area;
}

// Parsed opening hours for a single day of the week.
export type DayHours = {
  day: number; // 0=Mon, 1=Tue, ..., 6=Sun
  closed: boolean;
  open?: number; // minutes from midnight (e.g. 540 = 9:00)
  close?: number; // minutes from midnight (e.g. 1380 = 23:00)
};

export type Spot = {
  id: string; // place_id
  name: string;
  nameEn?: string;
  areaEn?: string;
  category: Category;
  emoji: string;
  rating: number;
  area: string;
  address?: string;
  latitude: number;
  longitude: number;
  savedFrom: 'instagram' | 'tiktok' | 'link';
  sourceUrl?: string;
  hours?: string;
  website?: string;
  phone?: string;
  photoUrl?: string;
  // Estimated visit duration in minutes, derived from the Google Places type.
  // null = excluded from day budget (lodging anchors, delivery-only, etc.).
  dwell: number | null;
  // Structured opening hours parsed from Google Places Japanese strings.
  openingHours?: DayHours[];
  // Community save count (bumped by DB trigger on spot_saves insert).
  saveCount: number;
  // Google Places user rating count.
  userRatingCount: number;
  // Google Places type info for meal-time scheduling heuristics.
  primaryType?: string;
  types?: string[];
};

// Row shape as stored in Supabase.
type SpotRow = {
  place_id: string;
  name: string | null;
  name_en: string | null;
  area_en: string | null;
  address: string | null;
  lat: number | null;
  lng: number | null;
  phone: string | null;
  opening_hours: string[] | null;
  photo_path: string | null;
  primary_type: string | null;
  primary_type_display: string | null;
  types: string[] | null;
  rating: number | null;
  user_rating_count: number | null;
  save_count: number | null;
  area: string | null;
  website: string | null;
  google_maps_uri: string | null;
  business_status: string | null;
  price_level: string | null;
};

// Keyword groups, in priority order. A Google type matches a group if it
// CONTAINS any keyword (so `ramen_restaurant` → Food via `restaurant`). Order
// matters: the first matching group wins. Geographical types (Area) are last so
// a real POI always beats an incidental `political`/`route` tag.
const GROUPS: { cat: Category; keys: string[] }[] = [
  { cat: 'Cafe', keys: ['coffee', 'cafe', 'bakery', 'tea_house', 'dessert', 'ice_cream', 'donut', 'bagel', 'confectionery', 'chocolate', 'candy', 'juice'] },
  { cat: 'Bar', keys: ['bar', 'pub', 'night_club', 'wine'] },
  { cat: 'Food', keys: ['restaurant', 'food', 'meal', 'izakaya', 'market', 'wholesaler', 'food_court'] },
  { cat: 'Wellness', keys: ['sauna', 'onsen', 'hot_spring', 'spa', 'wellness', 'massage', 'public_bath', 'yoga'] },
  { cat: 'Temple', keys: ['shrine', 'temple', 'church', 'mosque', 'synagogue', 'place_of_worship'] },
  { cat: 'Sight', keys: ['art_gallery', 'art_museum', 'museum', 'gallery', 'tourist_attraction', 'observation', 'landmark', 'monument', 'historical', 'cultural', 'performing_arts', 'sculpture'] },
  { cat: 'Nature', keys: ['park', 'garden', 'national_park', 'botanical', 'forest', 'beach', 'hiking', 'natural_feature', 'campground'] },
  { cat: 'Play', keys: ['amusement', 'theme_park', 'water_park', 'zoo', 'aquarium', 'stadium', 'arena', 'planetarium', 'ferris', 'roller_coaster', 'bowling', 'casino'] },
  { cat: 'Shop', keys: ['shopping_mall', 'mall', 'department_store', 'store', 'shop', 'supermarket', 'boutique'] },
  { cat: 'Lodging', keys: ['hotel', 'motel', 'resort', 'lodging', 'hostel', 'guest_house', 'inn', 'bed_and_breakfast'] },
  { cat: 'Area', keys: ['sublocality', 'locality', 'neighborhood', 'political', 'administrative_area', 'route', 'plus_code', 'postal'] },
];

// Match a Google type against a group key. Multi-word keys ('_' inside) use
// substring matching; single-word keys must match a whole underscore token.
// Plain `includes` mis-filed public_bath as Bar ('pub' ⊂ 'public') and would
// tag spanish_restaurant as Wellness ('spa' ⊂ 'spanish').
function typeMatches(t: string, k: string): boolean {
  if (k.includes('_')) return t.includes(k);
  return t === k || t.split('_').includes(k);
}

// Match a single Google type string against the groups (first hit wins).
function classify(type: string): Category | null {
  for (const g of GROUPS) if (g.keys.some((k) => typeMatches(type, k))) return g.cat;
  return null;
}

// Google Places type(s) → our Category. PRIMARY-FIRST: the authoritative
// `primary_type` decides; only if it's missing/unmapped do we fall back to
// scanning the (overlapping) `types` list by group priority. This stops stray
// tags from hijacking a place — e.g. Tokyo Tower carries an `art_gallery` tag,
// but its primary is `observation_deck`, so it's a Sight, not Art.
export function categoryFromTypes(primary: string | null, types: string[] | null): Category {
  if (primary) {
    const c = classify(primary);
    if (c) return c;
  }
  const all = (types ?? []).map((t) => String(t));
  for (const g of GROUPS) if (all.some((t) => g.keys.some((k) => typeMatches(t, k)))) return g.cat;
  return 'Other';
}

const EMOJI: Record<Category, string> = {
  Cafe: '☕️',
  Food: '🍜',
  Bar: '🍶',
  Sight: '📸',
  Temple: '⛩️',
  Nature: '🌳',
  Shop: '🛍️',
  Wellness: '♨️',
  Lodging: '🏨',
  Play: '🎢',
  Area: '🗺️',
  Other: '📍',
};

export function emojiFor(category: Category): string {
  return EMOJI[category];
}

export function dwellForCategory(category: Category): number | null {
  return DWELL_DEFAULT[category];
}

// --- Dwell time (minutes) -------------------------------------------------
// Rough per-place visit duration, used by the trip planner only to fill a
// day's time budget (prevent overpacking) — NOT to print minute-precise
// schedules. There is no authoritative dataset of visit duration per Google
// Places type: Google's "people typically spend…" lives in the Maps UI, not in
// the Places API. So these are hand-tuned estimates. Resolution mirrors
// categoryFromTypes: an explicit type override wins (primary first, then the
// types list); otherwise the category default applies. Lodging is a day anchor
// and delivery-only "restaurants" aren't destinations, so both return null
// (excluded from the budget).
const DWELL_DEFAULT: Record<Category, number | null> = {
  Cafe: 35,
  Food: 50,
  Bar: 90,
  Sight: 50,
  Temple: 35,
  Nature: 45,
  Shop: 35,
  Wellness: 90,
  Lodging: null,
  Play: 120,
  Area: 60,
  Other: null,
};

// Delivery / takeaway-only types: you don't spend time *at* the place.
const DWELL_SKIP = new Set<string>([
  'meal_delivery',
  'food_delivery',
  'meal_takeaway',
  'pizza_delivery',
]);

// Types whose typical visit differs from their category default. Minutes.
const DWELL_TYPE: Record<string, number> = {
  // Food — grab-and-go / standing
  hot_dog_stand: 15, snack_bar: 15, food_court: 15, coffee_stand: 15,
  bagel_shop: 20, donut_shop: 20, ice_cream_shop: 20, juice_shop: 20,
  kebab_shop: 20, sandwich_shop: 20, deli: 20, acai_shop: 20,
  dessert_shop: 20, cake_shop: 20, pastry_shop: 20, confectionery: 20,
  chocolate_shop: 20, salad_shop: 20, bakery: 20,
  burrito_restaurant: 20, taco_restaurant: 20, hot_dog_restaurant: 20,
  fast_food_restaurant: 30, cafeteria: 30, diner: 30, bistro: 30,
  noodle_shop: 30, ramen_restaurant: 30, tonkatsu_restaurant: 30,
  // Food — lingering / social
  buffet_restaurant: 90, steak_house: 90, seafood_restaurant: 90,
  sushi_restaurant: 90, oyster_bar_restaurant: 90, tapas_restaurant: 90,
  gastropub: 90,
  fine_dining_restaurant: 120, japanese_izakaya_restaurant: 120,
  korean_barbecue_restaurant: 120, yakiniku_restaurant: 120,
  hot_pot_restaurant: 120, mongolian_barbecue_restaurant: 120,
  fondue_restaurant: 120, brewpub: 120,
  // Cafe — you linger
  cat_cafe: 60, dog_cafe: 60, internet_cafe: 60, coffee_roastery: 60,
  // Bar — tasting/short vs night-out
  brewery: 60, winery: 60, sports_bar: 120, night_club: 120,
  // Sight — viewpoint/marker (short) vs museum (long)
  sculpture: 15, fountain: 15, tourist_information_center: 15,
  monument: 20, visitor_center: 20,
  observation_deck: 30, tourist_attraction: 30, cultural_landmark: 30,
  historical_landmark: 30, historical_place: 30, scenic_spot: 30,
  planetarium: 60,
  castle: 90, performing_arts_theater: 90,
  museum: 120, art_museum: 120, history_museum: 120,
  // Nature — scales with size
  plaza: 20,
  dog_park: 90, picnic_ground: 90, botanical_garden: 90,
  beach: 120, state_park: 120, lake: 120, river: 120, woods: 120,
  nature_preserve: 120, wildlife_refuge: 120, vineyard: 120,
  hiking_area: 150, off_roading_area: 150,
  national_park: 180, mountain_peak: 180, island: 180,
  // Shop — quick pickup vs full mall
  convenience_store: 15, gift_shop: 15, liquor_store: 15, tea_store: 15,
  supermarket: 30, grocery_store: 30, asian_grocery_store: 30,
  farmers_market: 30, book_store: 30, jewelry_store: 30, shoe_store: 30,
  cosmetics_store: 30, toy_store: 30, butcher_shop: 30,
  department_store: 90,
  shopping_mall: 120, hypermarket: 120, flea_market: 120, market: 120,
  warehouse_store: 120,
  // Wellness — quick treatment vs full bath/spa
  tanning_studio: 30,
  massage: 60, yoga_studio: 60, skin_care_clinic: 60, wellness_center: 60,
  // Play — ride (short) → theme park (half day)
  ferris_wheel: 30, roller_coaster: 30,
  video_arcade: 60, go_karting_venue: 60, miniature_golf_course: 60,
  skateboard_park: 60, karaoke: 60, bowling_alley: 60,
  paintball_center: 90,
  aquarium: 150, movie_theater: 150, live_music_venue: 150,
  comedy_club: 150, concert_hall: 150, opera_house: 150, philharmonic_hall: 150,
  zoo: 180, wildlife_park: 180,
  amusement_park: 240, amusement_center: 240, water_park: 240,
  // Recreation — no own category, so set explicitly (else they fall to Other=null)
  fishing_pond: 90,
  // Sports — no own category, so set explicitly (else they fall to Other=null)
  gym: 60, fitness_center: 60, tennis_court: 60, athletic_field: 60,
  swimming_pool: 90, ice_skating_rink: 90, stadium: 150, arena: 150,
  golf_course: 240, ski_resort: 360,
};

// Estimated minutes spent at a place, or null if it shouldn't consume the
// day's time budget (lodging anchors, delivery-only, and non-destination
// admin/service types). Takes the MAX dwell across ALL matching probe types
// so composite spots (e.g. amusement_center + amusement_park) get the longest
// realistic duration rather than the first-hit (which may be a short generic).
// DWELL_SKIP still short-circuits to null when the PRIMARY type is a skip type.
export function dwellMinutes(primary: string | null, types: string[] | null): number | null {
  // Short-circuit: if primary type itself is a skip type, exclude immediately.
  if (primary && DWELL_SKIP.has(primary)) return null;

  const all = (types ?? []).map((t) => String(t));
  const probe = primary ? [primary, ...all] : all;

  // Also short-circuit on skip types found in the list (preserve old behavior).
  for (const t of probe) {
    if (DWELL_SKIP.has(t)) return null;
  }

  // Take the MAX dwell across all matching types.
  let maxDwell = -1;
  for (const t of probe) {
    if (t in DWELL_TYPE && DWELL_TYPE[t] > maxDwell) {
      maxDwell = DWELL_TYPE[t];
    }
  }
  if (maxDwell >= 0) return maxDwell;

  return DWELL_DEFAULT[categoryFromTypes(primary, types)];
}

// Parse Japanese opening hours strings from Google Places.
// e.g. "月曜日: 9時00分～23時00分" → { day: 0, closed: false, open: 540, close: 1380 }
//      "月曜日: 定休日"            → { day: 0, closed: true }
//      "月曜日: 24 時間営業"       → { day: 0, closed: false, open: 0, close: 1440 }
const DAY_MAP: Record<string, number> = {
  '月曜日': 0, '火曜日': 1, '水曜日': 2, '木曜日': 3,
  '金曜日': 4, '土曜日': 5, '日曜日': 6,
  // English full names
  'Monday': 0, 'Tuesday': 1, 'Wednesday': 2, 'Thursday': 3,
  'Friday': 4, 'Saturday': 5, 'Sunday': 6,
  // English abbreviations
  'Mon': 0, 'Tue': 1, 'Wed': 2, 'Thu': 3,
  'Fri': 4, 'Sat': 5, 'Sun': 6,
};

function parseTimeMinutes(s: string): number {
  // "翌" prefix ("翌0時00分" = 0:00 the next day) → the time belongs to the
  // following calendar day, so add 24h. This keeps close > open for late-night
  // venues (e.g. bars open 18:00–翌1:00 → open 1080, close 1500) instead of
  // collapsing to close < open and being treated as permanently shut.
  const nextDay = s.includes('翌') ? 1440 : 0;

  // Japanese: "9時00分", "午後6時00分", "午前0時"
  const m = s.match(/(\d+)時(\d+)分/);
  const h = m ? null : s.match(/(\d+)時/);
  if (m || h) {
    const mm = (m ?? h)!;
    let hrs = parseInt(mm[1], 10);
    const mins = m ? parseInt(m[2], 10) : 0;
    // Japanese AM/PM markers (午前/午後). Mirror the 12h→24h logic below.
    if (s.includes('午後') && hrs !== 12) hrs += 12;
    if (s.includes('午前') && hrs === 12) hrs = 0;
    return hrs * 60 + mins + nextDay;
  }
  // English: "9:00 AM", "11:30 PM", "9:00\u202FAM"
  const en = s.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
  if (en) {
    let hrs = parseInt(en[1], 10);
    const mins = parseInt(en[2], 10);
    const isPM = en[3].toUpperCase() === 'PM';
    if (isPM && hrs !== 12) hrs += 12;
    if (!isPM && hrs === 12) hrs = 0;
    return hrs * 60 + mins + nextDay;
  }
  return nextDay;
}

export function parseOpeningHours(lines: string[]): DayHours[] {
  const result: DayHours[] = [];
  for (const line of lines) {
    const colonIdx = line.indexOf(':');
    if (colonIdx === -1) continue;
    const dayStr = line.slice(0, colonIdx).trim();
    const rest = line.slice(colonIdx + 1).trim();
    const dayNum = DAY_MAP[dayStr];
    if (dayNum === undefined) continue;

    if (rest.includes('定休日') || /^closed$/i.test(rest)) {
      result.push({ day: dayNum, closed: true });
    } else if (
      (rest.includes('24') && rest.includes('時間営業')) ||
      /open 24 hours/i.test(rest)
    ) {
      result.push({ day: dayNum, closed: false, open: 0, close: 1440 });
    } else {
      // Support Japanese ～, en-dash –, em-dash —, and spaced hyphen " - "
      // Split shifts ("11時30分～14時00分, 17時00分～22時00分") are stored as one
      // first-open to last-close window: DayHours has no field for the break.
      const parts = rest.split(/[,、]/).flatMap((range) => range.split(/～|–|—| - /));
      if (parts.length >= 2 && parts.length % 2 === 0) {
        const open = parseTimeMinutes(parts[0]);
        let close = parseTimeMinutes(parts[parts.length - 1]);
        // Generalize overnight handling: when close <= open the venue
        // spans midnight (e.g. "5:00 PM – 1:00 AM" → 1020..60). Treat
        // close as next-day by adding 1440. Japanese 翌 already adds
        // 1440 inside parseTimeMinutes; this catches English overnight.
        if (close <= open) close += 1440;
        result.push({
          day: dayNum,
          closed: false,
          open,
          close,
        });
      }
    }
  }
  return result;
}

function rowToSpot(r: SpotRow): Spot {
  const category = categoryFromTypes(r.primary_type, r.types);
  return {
    id: r.place_id,
    name: r.name ?? '',
    nameEn: r.name_en ?? undefined,
    areaEn: r.area_en ?? undefined,
    category,
    emoji: emojiFor(category),
    rating: r.rating ?? 0,
    // Normalize blank/whitespace areas to 'Other' so grouping/filtering (which
    // relies on `s.area || 'Other'`) never keys on an empty string.
    area: (r.area ?? '').trim() || 'Other',
    address: r.address ?? undefined,
    latitude: r.lat ?? 0,
    longitude: r.lng ?? 0,
    savedFrom: 'link',
    hours: r.opening_hours?.length ? r.opening_hours.join('\n') : undefined,
    website: r.website ? r.website.replace(/^https?:\/\//, '').replace(/\/$/, '') : undefined,
    phone: r.phone ?? undefined,
    photoUrl: r.photo_path ? spotPhotoUrl(r.photo_path) : undefined,
    dwell: dwellMinutes(r.primary_type, r.types),
    openingHours: r.opening_hours?.length ? parseOpeningHours(r.opening_hours) : undefined,
    saveCount: r.save_count ?? 0,
    userRatingCount: r.user_rating_count ?? 0,
    primaryType: r.primary_type ?? undefined,
    types: r.types ?? undefined,
  };
}

export async function fetchSpots(): Promise<Spot[]> {
  const rows = await sbGet<SpotRow[]>('spots?select=*&order=created_at.desc');
  return rows.map(rowToSpot);
}

// PostgREST caps a response at 1000 rows, so fetchSpots can miss older places.
export async function fetchSpotsByIds(placeIds: string[]): Promise<Spot[]> {
  const spots: Spot[] = [];
  for (let i = 0; i < placeIds.length; i += 50) {
    const ids = placeIds.slice(i, i + 50).map((id) => `"${id}"`).join(',');
    const rows = await sbGet<SpotRow[]>(`spots?select=*&place_id=in.(${encodeURIComponent(ids)})`);
    spots.push(...rows.map(rowToSpot));
  }
  return spots;
}

// Reverse of categoryFromTypes: a representative Places type per category, so a
// spot saved via the import flow round-trips back to the same category on fetch.
const CATEGORY_TYPE: Record<Category, string> = {
  Cafe: 'cafe',
  Food: 'restaurant',
  Bar: 'bar',
  Sight: 'tourist_attraction',
  Temple: 'place_of_worship',
  Nature: 'park',
  Shop: 'shopping_mall',
  Wellness: 'spa',
  Lodging: 'hotel',
  Play: 'amusement_park',
  Area: 'sublocality',
  Other: 'point_of_interest',
};

// Normalize a raw area string for storage: trim, and treat empty as null.
// (fetchSpots maps blank → 'Other' to match downstream `s.area || 'Other'`.)
function areaForDb(raw: string | null | undefined): string | null {
  const a = (raw ?? '').trim();
  return a.length ? a : null;
}

// Google Places metadata carried alongside a Spot for DB persistence. These
// fields don't affect display but are stored verbatim so the spot round-trips
// (types keep dwell/category accurate) and so the data business has full detail.
export type SpotInsertMeta = {
  primaryType?: string | null;
  types?: string[] | null;
  primaryTypeDisplay?: string | null;
  businessStatus?: string | null;
  userRatingCount?: number | null;
  priceLevel?: string | null;
  googleMapsUri?: string | null;
};

// Persist a newly imported spot to Supabase (insert-ignore on place_id).
// When meta.types are provided (from Google Places API), they are stored
// verbatim so that dwellMinutes/categoryFromTypes stay accurate on reload.
// Falls back to synthetic types derived from the category only for spots
// created without API data (e.g. demo/manual).
//
// Uses ignore-duplicates semantics so re-importing an existing place_id is a
// no-op (avoids 403 from the column-restricted UPDATE grant). When a photoPath
// is provided, a follow-up PATCH updates only photo_path (an allowed column).
export async function insertSpot(
  spot: Spot,
  address?: string,
  photoPath?: string,
  meta: SpotInsertMeta = {},
): Promise<void> {
  const fallbackType = CATEGORY_TYPE[spot.category];
  await sbInsertIgnore('spots', {
    place_id: spot.id,
    name: spot.name,
    address: address ?? null,
    lat: spot.latitude,
    lng: spot.longitude,
    phone: spot.phone ?? null,
    photo_path: photoPath ?? null,
    primary_type: meta.primaryType ?? fallbackType,
    primary_type_display: meta.primaryTypeDisplay ?? null,
    types: meta.types?.length ? meta.types : [fallbackType],
    rating: spot.rating || null,
    user_rating_count: meta.userRatingCount ?? null,
    area: areaForDb(spot.area),
    website: spot.website ?? null,
    google_maps_uri: meta.googleMapsUri ?? null,
    // Use the real status when known; fall back to OPERATIONAL only for
    // demo/manual spots created without Places API data.
    business_status: meta.businessStatus ?? 'OPERATIONAL',
    price_level: meta.priceLevel ?? null,
    opening_hours: spot.hours ? spot.hours.split('\n') : null,
  }, 'place_id');

  // If a photo was uploaded, patch the (allowed) photo_path column so
  // re-imports with a new photo still update the stored path.
  if (photoPath) {
    await sbPatch('spots', `place_id=eq.${encodeURIComponent(spot.id)}`, { photo_path: photoPath });
  }
}

// Patch only the photo_path column for an existing spot (allowed by RLS).
export async function patchSpotPhoto(placeId: string, photoPath: string): Promise<void> {
  await sbPatch('spots', `place_id=eq.${encodeURIComponent(placeId)}`, { photo_path: photoPath });
}

// Translate spot names to English via Gemini (fire-and-forget after save).
// Updates name_en / area_en in the DB and returns the same values by spot id, so
// the caller can update its copy without re-downloading the catalog.
const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';

function hasJapanese(text: string): boolean {
  return /[\u3000-\u303F\u3040-\u309F\u30A0-\u30FF\u4E00-\u9FFF]/.test(text);
}

export type SpotTranslation = { name_en?: string; area_en?: string };

export async function translateSpotNames(spots: { id: string; name: string; area?: string }[]): Promise<Record<string, SpotTranslation>> {
  const patches: Record<string, SpotTranslation> = {};
  if (spots.length === 0) return patches;

  // Split into spots that need Gemini translation (Japanese) vs those already in English.
  const needsTranslation = spots.filter((s) => hasJapanese(s.name));
  const alreadyEnglish = spots.filter((s) => !hasJapanese(s.name));

  try {
    const { getAccessToken } = require('../store/AuthStore');
    const token = await getAccessToken();

    const anon = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
    const authHeaders = {
      'Content-Type': 'application/json',
      apikey: anon,
      Authorization: `Bearer ${token}`,
    };

    // Build name_en map: translate Japanese names via Gemini; copy English names as-is.
    const nameEnMap: Record<string, string> = {};

    // English names: name_en = name verbatim (Google returned romaji/English already)
    for (const s of alreadyEnglish) {
      nameEnMap[s.id] = s.name;
    }

    // Collect unique Japanese areas for translation
    const jaAreas = [...new Set(spots.map((s) => s.area).filter((a): a is string => !!a && hasJapanese(a)))];
    const enAreas = [...new Set(spots.map((s) => s.area).filter((a): a is string => !!a && !hasJapanese(a)))];
    const areaMap: Record<string, string> = {};

    // English areas: copy as-is
    for (const a of enAreas) areaMap[a] = a;

    // Consolidate: merge Japanese names and areas into ONE gemini-translate
    // request, halving API calls. Split the response by index.
    const jaNames = needsTranslation.map((s) => s.name);
    const combined = [...jaNames, ...jaAreas];

    if (combined.length > 0) {
      const res = await fetch(`${SUPABASE_URL}/functions/v1/gemini-translate`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ names: combined }),
      });
      if (res.ok) {
        const { translated } = await res.json();
        if (Array.isArray(translated)) {
          // First jaNames.length entries are name translations
          for (let i = 0; i < jaNames.length && i < translated.length; i++) {
            if (translated[i] && !hasJapanese(translated[i])) {
              nameEnMap[needsTranslation[i].id] = translated[i];
            }
          }
          // Remaining entries are area translations
          for (let i = 0; i < jaAreas.length && (jaNames.length + i) < translated.length; i++) {
            if (translated[jaNames.length + i] && !hasJapanese(translated[jaNames.length + i])) {
              areaMap[jaAreas[i]] = translated[jaNames.length + i];
            }
          }
        }
      }
    }

    // Update DB
    const patchHeaders = {
      'Content-Type': 'application/json',
      apikey: anon,
      Authorization: `Bearer ${token}`,
      Prefer: 'return=minimal',
    };

    for (const s of spots) {
      const patch: SpotTranslation = {};
      if (nameEnMap[s.id]) patch.name_en = nameEnMap[s.id];
      if (s.area && areaMap[s.area]) patch.area_en = areaMap[s.area];
      if (Object.keys(patch).length > 0) {
        patches[s.id] = patch;
        fetch(`${SUPABASE_URL}/rest/v1/spots?place_id=eq.${encodeURIComponent(s.id)}`, {
          method: 'PATCH',
          headers: patchHeaders,
          body: JSON.stringify(patch),
        }).catch(() => {});
      }
    }
  } catch {
    // Non-critical, silently fail
  }
  return patches;
}

// Where a save came from (richer than Spot.savedFrom, which is only the SNS).
export type SaveSource = 'instagram' | 'tiktok' | 'search' | 'notes' | 'screenshots' | 'link';

// Log one save event per (place_id, device). The DB trigger bumps
// spots.save_count, so we can show / sell "how many people saved this place".
// Idempotent: the same device saving the same place again is ignored.
export async function recordSave(placeId: string, source: SaveSource, sourceUrl?: string, sourceTitle?: string): Promise<void> {
  const user_id = await getUserId();
  // No auth session yet (offline first launch). Skip rather than insert a row
  // that would fail RLS (user_id must equal auth.uid()); the caller's retry
  // queue re-attempts this once a session exists.
  if (!user_id) throw new Error('recordSave: no auth session');
  const user_save_seq = await nextSaveSeq();
  await sbInsertIgnore(
    'spot_saves',
    {
      place_id: placeId, user_id, source, user_save_seq,
      ...(sourceUrl ? { source_url: sourceUrl } : {}),
      ...(sourceTitle ? { source_title: sourceTitle } : {}),
    },
    'place_id,user_id',
  );
}

// ---------- Community sources (public view) ----------------------------------

export type SpotSource = {
  source: string | null;
  source_url: string;
  source_title: string | null;
  created_at: string;
};

// Fetch all sources for a place, newest first, deduplicated by source_url.
export async function fetchSpotSources(placeId: string): Promise<SpotSource[]> {
  const rows = await sbGet<SpotSource[]>(
    `spot_sources?place_id=eq.${encodeURIComponent(placeId)}&order=created_at.desc`,
  );
  const seen = new Set<string>();
  return rows.filter((r) => {
    if (seen.has(r.source_url)) return false;
    seen.add(r.source_url);
    return true;
  });
}

// Report a source card (best-effort insert into source_reports).
export async function reportSpotSource(placeId: string, sourceUrl: string): Promise<void> {
  const user_id = await getUserId();
  if (!user_id) return;
  await sbInsert('source_reports', {
    place_id: placeId,
    source_url: sourceUrl,
    reporter_id: user_id,
  });
}

export const TOKYO_REGION = {
  latitude: 35.68,
  longitude: 139.745,
  latitudeDelta: 0.12,
  longitudeDelta: 0.12,
};
