// Scratch: verify reservation pinning + TDL full-day with REAL spots.
import { planTrip } from '../src/lib/tripEngine';
import { categoryFromTypes, dwellMinutes, parseOpeningHours, emojiFor, type Spot } from '../src/data/spots';

// Rows are injected by run-repro-reserved.mjs (avoids node:fs types in app tsconfig).
const rows = (globalThis as any).__SPOT_ROWS__ as any[];
function rowToSpot(r: any): Spot {
  const category = categoryFromTypes(r.primary_type, r.types ?? []);
  return { id: r.place_id, name: r.name, category, emoji: emojiFor(category), rating: r.rating ?? 0,
    area: r.area ?? '', latitude: r.lat, longitude: r.lng, dwell: dwellMinutes(r.primary_type, r.types ?? []),
    openingHours: r.opening_hours ? parseOpeningHours(r.opening_hours) : undefined,
    saveCount: r.save_count ?? 0, userRatingCount: r.user_rating_count ?? 0, address: r.address ?? undefined,
    primaryType: r.primary_type ?? undefined, types: r.types ?? undefined } as Spot;
}
const byName = (n: string) => rowToSpot(rows.find((r: any) => r.name.includes(n)));
const fmt = (m: number) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}`;

// TEST 1: dinner reservation 19:00 day0 — Tokyo spots
{
  const picked = [byName('AFURI'), byName('浅草寺'), byName('渋谷スクランブル'), byName('明治神宮')];
  const r = await planTrip(picked, 1, { startDate: '2026-07-18', mustVisit: [{ spotId: picked[0].id, dayIndex: 0, timeMinutes: 19 * 60 }] });
  const nameOf = (id: string) => picked.find((s) => s.id === id)?.name ?? id;
  console.log('TEST1 (AFURI予約19:00, 1日):');
  r.days.forEach((d: any, i: number) => console.log(`  Day${i + 1}:`, d.spotIds.map(nameOf).join(' → ')));
  console.log('  candidates:', r.candidateReasons.map((c: any) => `${nameOf(c.id)}[${c.reason}]`).join(', ') || 'none');
}

// TEST 2: TDL in a 2-day Tokyo trip — should anchor a full day
{
  const picked = [byName('ディズニー'), byName('浅草寺'), byName('明治神宮'), byName('森美術館')];
  console.log('TEST2 TDL dwell =', picked[0].dwell, '(expect >= 240)');
  const r = await planTrip(picked, 2, { startDate: '2026-07-18', mustVisit: [] });
  const nameOf = (id: string) => picked.find((s) => s.id === id)?.name.slice(0, 14) ?? id;
  r.days.forEach((d: any, i: number) => console.log(`  Day${i + 1}:`, d.spotIds.map(nameOf).join(' → ')));
  console.log('  candidates:', r.candidateReasons.map((c: any) => `${nameOf(c.id)}[${c.reason}]`).join(', ') || 'none');
}

// TEST 3: two overlapping reservations — loser must be honest candidate
{
  const picked = [byName('AFURI'), byName('豊洲市場'), byName('浅草寺')];
  const r = await planTrip(picked, 1, { startDate: '2026-07-18', mustVisit: [
    { spotId: picked[0].id, dayIndex: 0, timeMinutes: 12 * 60 },
    { spotId: picked[1].id, dayIndex: 0, timeMinutes: 12 * 60 },
  ] });
  const nameOf = (id: string) => picked.find((s) => s.id === id)?.name ?? id;
  console.log('TEST3 (同時刻12:00予約×2):');
  r.days.forEach((d: any, i: number) => console.log(`  Day${i + 1}:`, d.spotIds.map(nameOf).join(' → ')));
  console.log('  candidates:', r.candidateReasons.map((c: any) => `${nameOf(c.id)}[${c.reason}]`).join(', ') || 'none');
}
