// One-command entry for the engine matrix test.
//
//   node scripts/run-matrix-test.mjs
//
// Same pattern as run-engine-test.mjs: registers the stub resolver so
// the REAL src/ engine can be imported under plain Node.
import { register } from 'node:module';
register('./stub-loader.mjs', import.meta.url);
await import('./engine-matrix-test.ts');
