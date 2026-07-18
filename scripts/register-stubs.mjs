// Registers the stub resolver hook, then hands off to the entry module.
// Used via: node --import ./scripts/register-stubs.mjs scripts/tripEngineStressTest.ts
import { register } from 'node:module';
register('./stub-loader.mjs', import.meta.url);
