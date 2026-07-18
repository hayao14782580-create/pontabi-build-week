// Derive country from lat/lng using bounding boxes.
// Covers major travel destinations for Pontabi users.

import type { Spot } from '../data/spots';

export type CountryInfo = {
  code: string;   // ISO 3166-1 alpha-2
  name: string;   // English
  nameJa: string; // Japanese
  flag: string;   // emoji flag
};

type BBox = { latMin: number; latMax: number; lngMin: number; lngMax: number };

const COUNTRIES: (CountryInfo & { bbox: BBox })[] = [
  { code: 'JP', name: 'Japan', nameJa: '日本', flag: '🇯🇵', bbox: { latMin: 24, latMax: 46, lngMin: 122, lngMax: 154 } },
  { code: 'TH', name: 'Thailand', nameJa: 'タイ', flag: '🇹🇭', bbox: { latMin: 5, latMax: 21, lngMin: 97, lngMax: 106 } },
  { code: 'TW', name: 'Taiwan', nameJa: '台湾', flag: '🇹🇼', bbox: { latMin: 21.5, latMax: 26, lngMin: 119, lngMax: 123 } },
  { code: 'KR', name: 'South Korea', nameJa: '韓国', flag: '🇰🇷', bbox: { latMin: 33, latMax: 39, lngMin: 124, lngMax: 132 } },
  { code: 'VN', name: 'Vietnam', nameJa: 'ベトナム', flag: '🇻🇳', bbox: { latMin: 8, latMax: 24, lngMin: 102, lngMax: 110 } },
  { code: 'SG', name: 'Singapore', nameJa: 'シンガポール', flag: '🇸🇬', bbox: { latMin: 1.15, latMax: 1.48, lngMin: 103.6, lngMax: 104.1 } },
  { code: 'MY', name: 'Malaysia', nameJa: 'マレーシア', flag: '🇲🇾', bbox: { latMin: 0.8, latMax: 7.5, lngMin: 99, lngMax: 119.5 } },
  { code: 'ID', name: 'Indonesia', nameJa: 'インドネシア', flag: '🇮🇩', bbox: { latMin: -11, latMax: 6, lngMin: 95, lngMax: 141 } },
  { code: 'PH', name: 'Philippines', nameJa: 'フィリピン', flag: '🇵🇭', bbox: { latMin: 4.5, latMax: 21.5, lngMin: 116, lngMax: 127 } },
  { code: 'US', name: 'United States', nameJa: 'アメリカ', flag: '🇺🇸', bbox: { latMin: 24, latMax: 50, lngMin: -125, lngMax: -66 } },
  { code: 'HI', name: 'Hawaii', nameJa: 'ハワイ', flag: '🇺🇸', bbox: { latMin: 18.5, latMax: 22.5, lngMin: -161, lngMax: -154 } },
  { code: 'FR', name: 'France', nameJa: 'フランス', flag: '🇫🇷', bbox: { latMin: 41, latMax: 51.5, lngMin: -5.5, lngMax: 10 } },
  { code: 'IT', name: 'Italy', nameJa: 'イタリア', flag: '🇮🇹', bbox: { latMin: 35.5, latMax: 47.5, lngMin: 6, lngMax: 19 } },
  { code: 'GB', name: 'United Kingdom', nameJa: 'イギリス', flag: '🇬🇧', bbox: { latMin: 49.5, latMax: 61, lngMin: -8.5, lngMax: 2 } },
  { code: 'AU', name: 'Australia', nameJa: 'オーストラリア', flag: '🇦🇺', bbox: { latMin: -44, latMax: -10, lngMin: 112, lngMax: 154 } },
];

export function countryFromCoords(lat: number, lng: number): CountryInfo | null {
  for (const c of COUNTRIES) {
    const { bbox } = c;
    if (lat >= bbox.latMin && lat <= bbox.latMax && lng >= bbox.lngMin && lng <= bbox.lngMax) {
      return { code: c.code, name: c.name, nameJa: c.nameJa, flag: c.flag };
    }
  }
  return null;
}

export type CountryGroup = { info: CountryInfo; spots: Spot[] };

/** Group spots by country, sorted by count descending. */
export function groupSpotsByCountry(spots: Spot[]): CountryGroup[] {
  const map = new Map<string, CountryGroup>();
  const unknown: Spot[] = [];

  for (const s of spots) {
    const info = countryFromCoords(s.latitude, s.longitude);
    if (!info) {
      unknown.push(s);
      continue;
    }
    // Hawaii → US for grouping
    const key = info.code === 'HI' ? 'US' : info.code;
    const existing = map.get(key);
    if (existing) {
      existing.spots.push(s);
    } else {
      const groupInfo = info.code === 'HI'
        ? { code: 'US', name: 'United States', nameJa: 'アメリカ', flag: '🇺🇸' }
        : info;
      map.set(key, { info: groupInfo, spots: [s] });
    }
  }

  if (unknown.length > 0) {
    map.set('XX', { info: { code: 'XX', name: 'Other', nameJa: 'その他', flag: '🌍' }, spots: unknown });
  }

  return [...map.values()].sort((a, b) => b.spots.length - a.spots.length);
}
