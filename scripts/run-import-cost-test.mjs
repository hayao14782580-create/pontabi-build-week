// Counts billed Place Details calls per import, against the real importSpot.ts.
//
//   node scripts/run-import-cost-test.mjs
import { register } from 'node:module';

process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://stub.test';
register('./stub-loader.mjs', import.meta.url);
await import('./import-cost-test.ts');
