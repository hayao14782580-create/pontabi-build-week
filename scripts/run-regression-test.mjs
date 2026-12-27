// Regression tests for country detection, opening hours and quota rewards.
//
//   node scripts/run-regression-test.mjs
import { register } from 'node:module';
register('./stub-loader.mjs', import.meta.url);
await import('./regression-test.ts');
