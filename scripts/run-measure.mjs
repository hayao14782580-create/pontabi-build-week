// Entry for the dedup/drop quality metric harness.
//   node scripts/run-measure.mjs
import { register } from 'node:module';
register('./stub-loader.mjs', import.meta.url);
await import('./measureQuality.ts');
