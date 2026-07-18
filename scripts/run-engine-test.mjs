// One-command entry for the trip-engine stress test.
//
//   node scripts/run-engine-test.mjs
//
// Registers the stub resolver (so the REAL src/ engine + parser can be imported
// under plain Node without react-native / supabase), then runs the test.
import { register } from 'node:module';
register('./stub-loader.mjs', import.meta.url);
await import('./tripEngineStressTest.ts');
