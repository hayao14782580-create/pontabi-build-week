// Derive a spot's country. The Google address names it, so that wins; lat/lng
// boxes are only a fallback for spots without a usable address.

import type { Spot } from '../data/spots';

export type CountryInfo = {
  code: string;   // ISO 3166-1 alpha-2
  name: string;   // English
  nameJa: string; // Japanese
  flag: string;   // emoji flag
};

type Box = [latMin: number, latMax: number, lngMin: number, lngMax: number];
type Country = CountryInfo & {
  aliases?: string[]; // other spellings Google uses in addresses
  boxes?: Box[];      // omitted = recognised by address only
};

// Boxes stay inside each country rather than covering all of it: near a border
// "Other" is better than filing a place under the wrong country.
const COUNTRIES: Country[] = [
  { code: 'JP', name: 'Japan', nameJa: '日本', flag: '🇯🇵', boxes: [
    [24, 30.9, 122.9, 132], [24, 34, 136, 154.1], [30.9, 34.9, 129.15, 137], [32.5, 33.4, 128.5, 129.2],
    [33, 41.6, 131.2, 142.5], [41.3, 45.6, 139.3, 146],
  ] },
  { code: 'KR', name: 'South Korea', nameJa: '韓国', flag: '🇰🇷', aliases: ['大韓民国'], boxes: [
    [33, 34, 125.8, 127.2], [34, 34.9, 125, 129.1], [34.9, 37.7, 125.5, 129.7], [37.7, 37.95, 126.65, 127], [37.7, 38.3, 127, 128.7], [37.4, 37.6, 130.7, 131],
  ] },
  { code: 'TW', name: 'Taiwan', nameJa: '台湾', flag: '🇹🇼', boxes: [[21.8, 25.4, 119.3, 122.1]] },
  { code: 'SG', name: 'Singapore', nameJa: 'シンガポール', flag: '🇸🇬', boxes: [[1.2, 1.44, 103.6, 104.05]] },
  { code: 'MY', name: 'Malaysia', nameJa: 'マレーシア', flag: '🇲🇾', boxes: [
    [2, 5.6, 100.2, 103.5], [1.46, 2, 102.8, 104.2], [1.2, 1.7, 110, 110.6], [5.6, 6.45, 99.6, 100.6], [4.8, 7, 115.5, 119.3],
  ] },
  { code: 'TH', name: 'Thailand', nameJa: 'タイ', flag: '🇹🇭', boxes: [
    [6.9, 10.4, 98, 100.7], [10.4, 12, 99, 102.3], [12, 15, 99.3, 102.3], [15, 17.5, 98.9, 104.4], [17.5, 20, 98, 100.4],
  ] },
  { code: 'VN', name: 'Vietnam', nameJa: 'ベトナム', flag: '🇻🇳', boxes: [
    [8.5, 10.4, 104.8, 107.6], [10.4, 12, 106.4, 109.4], [12, 15, 108, 109.5], [15, 16.6, 107.4, 109.2], [16.6, 18, 106.3, 107.4], [9.9, 10.45, 103.8, 104.1], [18, 21.4, 105.3, 107.3], [21.4, 22.4, 103.8, 105.4],
  ] },
  { code: 'ID', name: 'Indonesia', nameJa: 'インドネシア', flag: '🇮🇩', boxes: [
    [-9, -5.7, 105, 119.6], [-5.7, 0.9, 98.6, 104.5], [1, 4.4, 97, 99.9], [4, 5.9, 95, 98],
    [-4.2, 0.8, 109, 118], [-6, 1.8, 118.7, 125.3], [-4.5, 0.5, 126, 135],
  ] },
  { code: 'PH', name: 'Philippines', nameJa: 'フィリピン', flag: '🇵🇭', boxes: [[7.5, 19, 119.8, 126.7], [8.3, 12.4, 117.1, 119.8], [5.5, 7.5, 121.8, 126.7]] },
  { code: 'US', name: 'United States', nameJa: 'アメリカ', flag: '🇺🇸', aliases: ['アメリカ合衆国', 'USA'], boxes: [
    [18.5, 22.5, -161, -154], // Hawaii
    [32.8, 48.3, -124.8, -95.2], [30, 41.5, -95.2, -82.7], [24.4, 30.5, -82.7, -80], [30.5, 41.5, -82.7, -69.9], [41.5, 42.9, -78.7, -69.9], [42.9, 45, -76, -70.6], [41.5, 46, -95.2, -84.8], [41.5, 42.9, -84.8, -83.04],
    [32.55, 32.8, -117.3, -116.9], [31.5, 32.8, -111.5, -109], [28.5, 32.8, -99, -95.2], [28.9, 30, -95.2, -88.9], [58.5, 70, -165, -141.1],
  ] },
  { code: 'FR', name: 'France', nameJa: 'フランス', flag: '🇫🇷', boxes: [
    [43.4, 48.8, -1.4, 5.8], [48.8, 50.1, -1.9, 4], [47.3, 48.8, -4.9, -1.4], [50.1, 50.9, 1.6, 2.6], [50.4, 50.7, 2.6, 3.1], [47.7, 49.2, 4, 7.5], [48.1, 48.7, 7.5, 7.78], [45, 46.05, 5.8, 6.95], [43, 43.8, 3, 7.4], [41.35, 43.05, 8.5, 9.6],
  ] },
  { code: 'IT', name: 'Italy', nameJa: 'イタリア', flag: '🇮🇹', boxes: [
    [44.2, 45.7, 7.3, 13.1], [43.95, 44.2, 8.1, 9.9], [45.7, 45.83, 9, 10.6], [45.7, 46.4, 10.6, 13.3], [42.2, 44.2, 9.9, 14.2], [38, 42.2, 11.8, 18.6], [36.6, 38.3, 12.4, 15.7], [38.8, 41.3, 8.1, 9.9],
  ] },
  { code: 'GB', name: 'United Kingdom', nameJa: 'イギリス', flag: '🇬🇧', aliases: ['UK', '英国'], boxes: [
    [50, 51.1, -5.8, 1.35], [54.55, 55.2, -6.4, -5.4], [51.1, 53, -5.4, 1.8], [53, 55, -4.8, 0.4], [55, 55.5, -6, -1.6], [55.5, 59, -7.5, -1.6],
  ] },
  { code: 'AU', name: 'Australia', nameJa: 'オーストラリア', flag: '🇦🇺', boxes: [[-44, -11, 113, 154]] },
  { code: 'CN', name: 'China', nameJa: '中国', flag: '🇨🇳', aliases: ['中華人民共和国'] },
  { code: 'HK', name: 'Hong Kong', nameJa: '香港', flag: '🇭🇰' },
  { code: 'MO', name: 'Macao', nameJa: 'マカオ', flag: '🇲🇴', aliases: ['Macau'] },
  { code: 'ES', name: 'Spain', nameJa: 'スペイン', flag: '🇪🇸' },
  { code: 'PT', name: 'Portugal', nameJa: 'ポルトガル', flag: '🇵🇹' },
  { code: 'DE', name: 'Germany', nameJa: 'ドイツ', flag: '🇩🇪' },
  { code: 'CH', name: 'Switzerland', nameJa: 'スイス', flag: '🇨🇭' },
  { code: 'AT', name: 'Austria', nameJa: 'オーストリア', flag: '🇦🇹' },
  { code: 'BE', name: 'Belgium', nameJa: 'ベルギー', flag: '🇧🇪' },
  { code: 'NL', name: 'Netherlands', nameJa: 'オランダ', flag: '🇳🇱' },
  { code: 'CA', name: 'Canada', nameJa: 'カナダ', flag: '🇨🇦' },
];

const toInfo = ({ code, name, nameJa, flag }: Country): CountryInfo => ({ code, name, nameJa, flag });

// Google puts the country first ("日本、〒150-…", "大韓民国 Seoul…") or last
// ("…, 00184 Roma RM, イタリア"), so match only a whole word at either end.
export function countryFromAddress(address: string): CountryInfo | null {
  const words = address.split(/[\s,、，]+/).filter(Boolean);
  if (words.length === 0) return null;
  const text = ` ${words.join(' ').toLowerCase()} `;
  for (const c of COUNTRIES) {
    for (const label of [c.name, c.nameJa, ...(c.aliases ?? [])]) {
      const word = ` ${label.toLowerCase()} `;
      if (text.startsWith(word) || text.endsWith(word)) return toInfo(c);
    }
  }
  return null;
}

export function countryFromCoords(lat: number, lng: number): CountryInfo | null {
  const hit = COUNTRIES.find((c) => c.boxes?.some(
    ([latMin, latMax, lngMin, lngMax]) => lat >= latMin && lat <= latMax && lng >= lngMin && lng <= lngMax,
  ));
  return hit ? toInfo(hit) : null;
}

export type CountryGroup = { info: CountryInfo; spots: Spot[] };

/** Group spots by country, sorted by count descending. */
export function groupSpotsByCountry(spots: Spot[]): CountryGroup[] {
  const map = new Map<string, CountryGroup>();
  const unknown: Spot[] = [];

  for (const s of spots) {
    const info = (s.address ? countryFromAddress(s.address) : null)
      ?? countryFromCoords(s.latitude, s.longitude);
    if (!info) {
      unknown.push(s);
      continue;
    }
    const existing = map.get(info.code);
    if (existing) existing.spots.push(s);
    else map.set(info.code, { info, spots: [s] });
  }

  if (unknown.length > 0) {
    map.set('XX', { info: { code: 'XX', name: 'Other', nameJa: 'その他', flag: '🌍' }, spots: unknown });
  }

  return [...map.values()].sort((a, b) => b.spots.length - a.spots.length);
}
