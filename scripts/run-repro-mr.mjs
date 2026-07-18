import { register } from 'node:module';
register('./stub-loader.mjs', import.meta.url);
await import('./repro-multiregion.ts');
