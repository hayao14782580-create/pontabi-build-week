import { register } from 'node:module';
import { readFileSync } from 'node:fs';
register('./stub-loader.mjs', import.meta.url);
globalThis.__SPOT_ROWS__ = JSON.parse(readFileSync('/tmp/spots_dump.json', 'utf8'));
await import('./repro-hotelonly.ts');
