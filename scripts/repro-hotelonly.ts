import { planTrip } from '../src/lib/tripEngine';
import { categoryFromTypes, dwellMinutes, parseOpeningHours, emojiFor, type Spot } from '../src/data/spots';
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
const picked = [byName('月洸樹'), byName('上野恩賜公園'), byName('新宿御苑')];
const r = await planTrip(picked, 3, { startDate: '2026-07-12', mustVisit: [], lodgingSpotIds: [picked[0].id], lodgingSpotId: picked[0].id });
const nameOf = (id: string) => picked.find((s) => s.id === id)?.name ?? id;
r.days.forEach((d: any, i: number) => console.log(`Day${i + 1}:`, d.spotIds.map(nameOf).join(' → ') || '(EMPTY)'));
console.log('candidates:', r.candidateReasons.map((c: any) => `${nameOf(c.id)}[${c.reason}]`).join(', ') || 'none');
console.log('assumptions:', JSON.stringify(r.assumptions));
console.log('suggestion:', r.suggestion);
