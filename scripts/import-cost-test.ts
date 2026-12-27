import { analyzeText, analyzeUrl, searchPlaces } from '../src/lib/importSpot';
import type { Spot } from '../src/data/spots';

// Local helper: this file is type-checked with the app, which has no node types.
function check(ok: boolean, label: string): void {
  if (!ok) throw new Error(`import cost test failed: ${label}`);
}

const URL_IN = 'https://www.tiktok.com/@x/video/1';
const noCache = () => undefined;

let names: string[] = [];
let closed = new Set<string>();
let detailCalls: string[] = [];
let offline: (url: string) => boolean = () => false;

globalThis.fetch = (async (input: unknown, init?: { body?: string }) => {
  const url = String(input);
  const body = init?.body ? JSON.parse(init.body) : {};
  if (offline(url)) throw new TypeError('Network request failed');
  const json = (data: unknown) => new Response(JSON.stringify(data));
  if (url.includes('tiktok.com/oembed')) return json({ title: 'caption text' });
  if (url.endsWith('/gemini-extract')) return json({ names });
  if (url.endsWith('/places-search')) return json({ placeIds: ['a', 'b', 'c', 'd', 'e'].slice(0, body.maxResults) });
  if (url.endsWith('/places-details')) {
    detailCalls.push(body.placeId);
    return json({
      place: {
        placeId: body.placeId, name: body.placeId, address: '', latitude: 35, longitude: 139,
        primaryType: 'cafe', types: ['cafe'],
        businessStatus: closed.has(body.placeId) ? 'CLOSED_PERMANENTLY' : 'OPERATIONAL',
      },
    });
  }
  throw new Error(`unexpected fetch: ${url}`);
}) as unknown as typeof fetch;

async function run(label: string, expected: string[], action: () => Promise<unknown>) {
  detailCalls = [];
  const result = await action();
  console.log(`${label}: ${detailCalls.length} Place Details call(s)`);
  check(detailCalls.join() === expected.join(), `${label} (called: ${detailCalls.join() || 'none'})`);
  return result as Awaited<ReturnType<typeof analyzeUrl>>;
}

names = ['AFURI'];
let r = await run('named caption, auto-confirmed', ['a'], () => analyzeUrl(URL_IN, noCache));
check(r.status === 'found' && r.autoConfirm && r.candidate.id === 'a', 'auto-confirms the top hit');

r = await run('named caption, already in DB', [], () => analyzeUrl(URL_IN, (id) => ({ id, name: id }) as Spot));
check(r.status === 'found' && r.autoConfirm, 'cached hit auto-confirms');

closed = new Set(['a']);
r = await run('named caption, top hit closed', ['a', 'b', 'c'], () => analyzeUrl(URL_IN, noCache));
check(r.status === 'found' && !r.autoConfirm && r.candidate.id === 'b' && r.alternatives.length === 1, 'falls back to the chooser');
closed = new Set();

names = [];
r = await run('no name found, chooser shown', ['a', 'b', 'c'], () => analyzeUrl(URL_IN, noCache));
check(r.status === 'found' && !r.autoConfirm && r.alternatives.length === 2, 'chooser has alternatives');

r = await run('no name found, share queue', ['a'], () => analyzeUrl(URL_IN, noCache, { alternatives: false }));
check(r.status === 'found' && r.candidate.id === 'a', 'share queue keeps the top hit');

await run('manual search list', ['a', 'b', 'c', 'd', 'e'], () => searchPlaces('cafe', noCache));

// Offline must read as "retry later", never as "no such place": the share queue
// deletes a link once it is told the place does not exist.
const isNetwork = (x: Awaited<ReturnType<typeof analyzeUrl>>) => x.status === 'none' && x.message === 'import.error.network';
names = ['AFURI'];
for (const part of ['tiktok.com', 'places-search', 'places-details', 'stub.test']) {
  offline = (url) => url.includes(part);
  check(isNetwork(await analyzeUrl(URL_IN, noCache)), `offline at ${part}`);
}
offline = (url) => url.includes('places-details');
check((await searchPlaces('cafe', noCache)).status === 'error', 'search reports offline');
check((await analyzeText('AFURI', noCache)).status === 'error', 'notes report offline');
offline = () => false;
closed = new Set(['a', 'b', 'c']);
r = await analyzeUrl(URL_IN, noCache);
check(r.status === 'none' && r.message === 'import.error.noDetails', 'all closed is final, not a network error');

console.log('import cost tests passed');
