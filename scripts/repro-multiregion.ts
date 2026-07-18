import { planTrip } from '../src/lib/tripEngine';
import type { Spot } from '../src/data/spots';

const mk = (id: string, name: string, lat: number, lng: number, opts?: Partial<Spot>): Spot => ({
  id, name, category: 'Sight', emoji: '', rating: 4.5, area: '', latitude: lat, longitude: lng,
  dwell: 90, saveCount: 0, userRatingCount: 100, savedFrom: 'link',
  ...opts,
} as Spot);

// ── Case 1: Hokkaido + Okinawa, 3 days ─────────────────────────────────────
// Expected: 2 regions, no candidates, no empty day.
// e.g. Day1 Okinawa, Day2 Okinawa, Day3 Hokkaido (order may differ)
// assumptions.interRegionFlight = true
console.log('=== Case 1: Hokkaido + Okinawa, 3 days ===');
{
  const spots = [
    mk('hk', 'Sapporo Clock Tower (Hokkaido)', 43.0687, 141.3508),
    mk('ok1', 'Shuri Castle (Okinawa)', 26.217, 127.7195),
    mk('ok2', 'Churaumi Aquarium (Okinawa)', 26.694, 127.878),
  ];
  const r = await planTrip(spots, 3, { startDate: '2026-07-12', mustVisit: [] });
  const nameOf = (id: string) => spots.find((s) => s.id === id)?.name ?? id;
  r.days.forEach((d: any, i: number) => console.log(`  Day${i + 1}:`, d.spotIds.map(nameOf).join(' -> ') || '(EMPTY)'));
  console.log('  candidates:', r.candidateReasons.map((c: any) => `${nameOf(c.id)}[${c.reason}]`).join(', ') || 'none');
  console.log('  suggestion:', r.suggestion ?? 'none');
  console.log('  interRegionFlight:', r.assumptions.interRegionFlight);
  console.log('  regions:', r.assumptions.regions.map((reg) => `[${reg.spotIds.join(',')}] ${reg.days}d ${reg.transport}`).join(' | '));
  // Verify no empty days
  const emptyDays = r.days.filter((d) => d.spotIds.length === 0);
  if (emptyDays.length > 0) console.log('  FAIL: empty days found');
  else console.log('  PASS: no empty days');
  // Verify no candidates
  if (r.candidates.length > 0) console.log('  FAIL: unexpected candidates');
  else console.log('  PASS: no candidates');
  // Verify inter-region flight
  if (r.assumptions.interRegionFlight) console.log('  PASS: interRegionFlight = true');
  else console.log('  FAIL: interRegionFlight should be true');
}

// ── Case 2: 3 regions (Hokkaido + Okinawa + Tokyo), 2 days ──────────────────
// Expected: smallest region dropped as tooFar, suggestion mentions needed days.
console.log('\n=== Case 2: 3 regions (Hokkaido + Okinawa + Tokyo), 2 days ===');
{
  const spots = [
    mk('hk', 'Sapporo Clock Tower (Hokkaido)', 43.0687, 141.3508),
    mk('ok1', 'Shuri Castle (Okinawa)', 26.217, 127.7195),
    mk('tk1', 'Tokyo Tower', 35.6586, 139.7454),
  ];
  const r = await planTrip(spots, 2, { startDate: '2026-07-12', mustVisit: [] });
  const nameOf = (id: string) => spots.find((s) => s.id === id)?.name ?? id;
  r.days.forEach((d: any, i: number) => console.log(`  Day${i + 1}:`, d.spotIds.map(nameOf).join(' -> ') || '(EMPTY)'));
  console.log('  candidates:', r.candidateReasons.map((c: any) => `${nameOf(c.id)}[${c.reason}]`).join(', ') || 'none');
  console.log('  suggestion:', r.suggestion ?? 'none');
  console.log('  interRegionFlight:', r.assumptions.interRegionFlight);
  console.log('  regions:', r.assumptions.regions.map((reg) => `[${reg.spotIds.join(',')}] ${reg.days}d ${reg.transport}`).join(' | '));
  // Verify a region was dropped as tooFar
  const tooFarCandidates = r.candidateReasons.filter((c) => c.reason === 'tooFar');
  if (tooFarCandidates.length > 0) console.log(`  PASS: ${tooFarCandidates.length} spot(s) dropped as tooFar`);
  else console.log('  FAIL: expected tooFar drops');
  // Verify suggestion
  if (r.suggestion) console.log(`  PASS: suggestion = ${r.suggestion}`);
  else console.log('  FAIL: expected a suggestion for extra days');
}

// ── Case 3: 2 lodgings (one per region) via lodgingSpotIds ──────────────────
// Expected: each region's days anchored by its lodging, no noDwell drop for
// lodging spots, days allocated properly.
console.log('\n=== Case 3: 2 lodgings (one per region) via lodgingSpotIds ===');
{
  const spots = [
    // Okinawa region
    mk('ok_hotel', 'Okinawa Hotel', 26.334, 127.77, { category: 'Lodging', dwell: null }),
    mk('ok1', 'Shuri Castle (Okinawa)', 26.217, 127.7195),
    mk('ok2', 'Churaumi Aquarium (Okinawa)', 26.694, 127.878),
    mk('ok3', 'Kokusai Street (Okinawa)', 26.215, 127.686),
    // Tokyo region
    mk('tk_hotel', 'Tokyo Hotel', 35.681, 139.767, { category: 'Lodging', dwell: null }),
    mk('tk1', 'Tokyo Tower', 35.6586, 139.7454),
    mk('tk2', 'Senso-ji (Tokyo)', 35.7148, 139.7967),
    mk('tk3', 'Meiji Shrine (Tokyo)', 35.6764, 139.6993),
  ];
  const r = await planTrip(spots, 4, {
    startDate: '2026-07-12',
    mustVisit: [],
    lodgingSpotIds: ['ok_hotel', 'tk_hotel'],
  });
  const nameOf = (id: string) => spots.find((s) => s.id === id)?.name ?? id;
  r.days.forEach((d: any, i: number) => console.log(`  Day${i + 1}:`, d.spotIds.map(nameOf).join(' -> ') || '(EMPTY)'));
  console.log('  candidates:', r.candidateReasons.map((c: any) => `${nameOf(c.id)}[${c.reason}]`).join(', ') || 'none');
  console.log('  suggestion:', r.suggestion ?? 'none');
  console.log('  interRegionFlight:', r.assumptions.interRegionFlight);
  console.log('  regions:', r.assumptions.regions.map((reg) => `[${reg.spotIds.join(',')}] ${reg.days}d ${reg.transport}`).join(' | '));
  // Verify lodging spots are NOT in candidates as noDwell
  const lodgingInCandidates = r.candidateReasons.filter((c) =>
    (c.id === 'ok_hotel' || c.id === 'tk_hotel') && c.reason === 'noDwell'
  );
  if (lodgingInCandidates.length === 0) console.log('  PASS: lodging spots not dropped as noDwell');
  else console.log(`  FAIL: lodging spots dropped as noDwell: ${lodgingInCandidates.map((c) => c.id).join(', ')}`);
  // Verify no empty days
  const emptyDays = r.days.filter((d) => d.spotIds.length === 0);
  if (emptyDays.length > 0) console.log(`  FAIL: ${emptyDays.length} empty day(s)`);
  else console.log('  PASS: no empty days');
  // Verify days are allocated (should be 2 per region roughly)
  if (r.assumptions.regions.length === 2) console.log('  PASS: 2 regions detected');
  else console.log(`  FAIL: expected 2 regions, got ${r.assumptions.regions.length}`);
}
