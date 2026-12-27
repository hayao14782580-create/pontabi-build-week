import { countryFromAddress, countryFromCoords, groupSpotsByCountry } from '../src/lib/countryFromCoords';
import { parseOpeningHours, type Spot } from '../src/data/spots';

let failures = 0;
function equal(actual: unknown, expected: unknown, label: string): void {
  if (JSON.stringify(actual) === JSON.stringify(expected)) return;
  failures++;
  console.error(`FAIL ${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
}

// ── Country from coordinates (null = "Other") ──
const CITIES: [string, number, number, string | null][] = [
  ['Tokyo', 35.68, 139.76, 'JP'], ['Osaka', 34.69, 135.5, 'JP'], ['Kyoto', 35.01, 135.77, 'JP'],
  ['Sapporo', 43.06, 141.35, 'JP'], ['Wakkanai', 45.41, 141.67, 'JP'], ['Nemuro', 43.33, 145.58, 'JP'],
  ['Hakodate', 41.77, 140.73, 'JP'], ['Sendai', 38.27, 140.87, 'JP'], ['Kanazawa', 36.56, 136.66, 'JP'],
  ['Sado', 38.02, 138.37, 'JP'], ['Oki', 36.2, 133.3, 'JP'], ['Matsue', 35.47, 133.05, 'JP'], ['Hiroshima', 34.39, 132.45, 'JP'],
  ['Hagi', 34.41, 131.4, 'JP'], ['Kochi', 33.56, 133.53, 'JP'], ['Fukuoka', 33.59, 130.4, 'JP'],
  ['Nagasaki', 32.75, 129.88, 'JP'], ['Goto', 32.7, 128.84, 'JP'], ['Tsushima', 34.2, 129.29, 'JP'],
  ['Kagoshima', 31.6, 130.56, 'JP'], ['Yakushima', 30.34, 130.5, 'JP'], ['Amami', 28.38, 129.49, 'JP'],
  ['Naha', 26.21, 127.68, 'JP'], ['Miyako', 24.8, 125.28, 'JP'], ['Ishigaki', 24.34, 124.16, 'JP'],
  ['Yonaguni', 24.47, 123, 'JP'], ['Chichijima', 27.09, 142.19, 'JP'], ['Hachijo', 33.11, 139.79, 'JP'],
  ['Seoul', 37.57, 126.98, 'KR'], ['Busan', 35.18, 129.08, 'KR'], ['Haeundae', 35.16, 129.16, 'KR'],
  ['Jeju', 33.5, 126.53, 'KR'], ['Gyeongju', 35.86, 129.22, 'KR'], ['Sokcho', 38.2, 128.59, 'KR'],
  ['Taipei', 25.03, 121.57, 'TW'], ['Kaohsiung', 22.63, 120.3, 'TW'], ['Hualien', 23.99, 121.6, 'TW'],
  ['Bangkok', 13.76, 100.5, 'TH'], ['Chiang Mai', 18.79, 98.98, 'TH'], ['Phuket', 7.88, 98.39, 'TH'],
  ['Penang', 5.41, 100.34, 'MY'], ['Kuala Lumpur', 3.14, 101.69, 'MY'], ['Langkawi', 6.35, 99.8, 'MY'],
  ['Kota Kinabalu', 5.98, 116.07, 'MY'], ['Singapore', 1.29, 103.85, 'SG'],
  ['Hanoi', 21.03, 105.85, 'VN'], ['Da Nang', 16.05, 108.2, 'VN'], ['Ho Chi Minh', 10.78, 106.7, 'VN'],
  ['Bali', -8.65, 115.22, 'ID'], ['Jakarta', -6.2, 106.85, 'ID'], ['Manila', 14.6, 120.98, 'PH'], ['Cebu', 10.32, 123.89, 'PH'],
  ['New York', 40.71, -74.01, 'US'], ['Los Angeles', 34.05, -118.24, 'US'], ['Honolulu', 21.31, -157.86, 'US'],
  ['Miami', 25.76, -80.19, 'US'], ['Chicago', 41.88, -87.63, 'US'], ['Boston', 42.36, -71.06, 'US'], ['Seattle', 47.61, -122.33, 'US'],
  ['Paris', 48.86, 2.35, 'FR'], ['Nice', 43.7, 7.27, 'FR'], ['Lyon', 45.76, 4.84, 'FR'],
  ['Rome', 41.9, 12.5, 'IT'], ['Milan', 45.46, 9.19, 'IT'], ['Venice', 45.44, 12.32, 'IT'], ['Florence', 43.77, 11.26, 'IT'],
  ['London', 51.51, -0.13, 'GB'], ['Edinburgh', 55.95, -3.19, 'GB'], ['Sydney', -33.87, 151.21, 'AU'],
  ['Iki', 33.75, 129.69, 'JP'], ['Paju', 37.76, 126.78, 'KR'], ['Johor Bahru', 1.49, 103.74, 'MY'], ['Kuching', 1.55, 110.35, 'MY'],
  ['Hue', 16.46, 107.59, 'VN'], ['Phu Quoc', 10.22, 103.97, 'VN'], ['Sapa', 22.34, 103.84, 'VN'], ['Medan', 3.59, 98.67, 'ID'],
  ['Makassar', -5.15, 119.43, 'ID'], ['Komodo', -8.55, 119.49, 'ID'], ['El Nido', 11.2, 119.41, 'PH'], ['Boracay', 11.97, 121.92, 'PH'],
  ['San Diego', 32.72, -117.16, 'US'], ['Houston', 29.76, -95.37, 'US'], ['New Orleans', 29.95, -90.07, 'US'], ['Detroit', 42.33, -83.05, 'US'],
  ['Anchorage', 61.22, -149.9, 'US'], ['Orlando', 28.54, -81.38, 'US'], ['Washington', 38.9, -77.04, 'US'], ['Las Vegas', 36.17, -115.14, 'US'],
  ['Strasbourg', 48.58, 7.75, 'FR'], ['Lille', 50.63, 3.06, 'FR'], ['Chamonix', 45.92, 6.87, 'FR'], ['Marseille', 43.3, 5.37, 'FR'], ['Bordeaux', 44.84, -0.58, 'FR'],
  ['Turin', 45.07, 7.69, 'IT'], ['Cinque Terre', 44.13, 9.71, 'IT'], ['Como', 45.81, 9.08, 'IT'], ['Naples', 40.85, 14.27, 'IT'], ['Palermo', 38.12, 13.36, 'IT'],
  ['Belfast', 54.6, -5.93, 'GB'], ['Liverpool', 53.41, -2.99, 'GB'], ['Perth', -31.95, 115.86, 'AU'],
  // Not in the list: must never be filed under a neighbour.
  ['Barcelona', 41.39, 2.17, null], ['Toronto', 43.65, -79.38, null], ['Vancouver', 49.28, -123.12, null],
  ['Montreal', 45.5, -73.57, null], ['Vladivostok', 43.12, 131.89, null], ['Harbin', 45.8, 126.53, null],
  ['Phnom Penh', 11.56, 104.92, null], ['Siem Reap', 13.36, 103.86, null], ['Vientiane', 17.97, 102.63, null],
  ['Geneva', 46.2, 6.14, null], ['Brussels', 50.85, 4.35, null], ['Dublin', 53.35, -6.26, null],
  ['Hong Kong', 22.32, 114.17, null], ['Shanghai', 31.23, 121.47, null], ['Tijuana', 32.51, -117.04, null],
  ['Nassau', 25.05, -77.35, null], ['Cancun', 21.16, -86.85, null], ['Windsor', 42.3, -83.03, null], ['Lugano', 46, 8.95, null],
  ['Dubrovnik', 42.65, 18.09, null], ['Basel', 47.56, 7.59, null], ['Pyongyang', 39.02, 125.75, null], ['Dili', -8.56, 125.57, null],
];
for (const [city, lat, lng, code] of CITIES) equal(countryFromCoords(lat, lng)?.code ?? null, code, city);

// ── Country from address ──
const ADDRESSES: [string, string | null][] = [
  ['日本、〒150-0001 東京都渋谷区神宮前1-1', 'JP'],
  ['大韓民国 Seoul, Jongno-gu, Sajik-ro, 161', 'KR'],
  ['350 5th Ave, New York, NY 10118 アメリカ合衆国', 'US'],
  ['Carrer de Mallorca, 401, 08013 Barcelona, スペイン', 'ES'],
  ['Piazza del Duomo, 20122 Milano MI, イタリア', 'IT'],
  ['Westminster, London SW1A 0AA イギリス', 'GB'],
  ['123 Main St, Toronto, ON, Canada', 'CA'],
  ['東京都中央区日本橋1-1', null], ['', null],
];
for (const [address, code] of ADDRESSES) equal(countryFromAddress(address)?.code ?? null, code, address);

const at = (id: string, latitude: number, longitude: number, address?: string) => ({ id, latitude, longitude, address }) as Spot;
equal(
  groupSpotsByCountry([
    at('a', 37.57, 126.98), at('b', 35.18, 129.08, '大韓民国 Busan'), at('c', 21.31, -157.86), at('d', 41.39, 2.17),
  ]).map((g) => [g.info.code, g.spots.map((s) => s.id)]),
  [['KR', ['a', 'b']], ['US', ['c']], ['XX', ['d']]],
  'grouping',
);

// ── Opening hours ──
const HOURS: [string, unknown[]][] = [
  ['月曜日: 11時30分～14時00分, 17時00分～22時00分', [{ day: 0, closed: false, open: 690, close: 1320 }]],
  ['月曜日: 11時30分～14時00分、17時00分～翌1時00分', [{ day: 0, closed: false, open: 690, close: 1500 }]],
  ['Monday: 11:30 AM – 2:00 PM, 5:00 PM – 1:00 AM', [{ day: 0, closed: false, open: 690, close: 1500 }]],
  ['火曜日: 9時00分～23時00分', [{ day: 1, closed: false, open: 540, close: 1380 }]],
  ['水曜日: 定休日', [{ day: 2, closed: true }]],
  ['木曜日: 24 時間営業', [{ day: 3, closed: false, open: 0, close: 1440 }]],
  ['金曜日: 不明', []],
];
for (const [line, expected] of HOURS) equal(parseOpeningHours([line]), expected, line);

if (failures) throw new Error(`${failures} regression check(s) failed`);
console.log('regression tests passed');
