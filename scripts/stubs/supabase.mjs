// Test stub for src/lib/supabase. spots.ts imports these at module load but the
// parse functions we exercise never call them. Throwing on use surfaces any
// accidental network dependency in the tested code path.
const notImplemented = (name) => () => {
  throw new Error(`supabase stub: ${name}() called during engine stress test`);
};
export const sbGet = notImplemented('sbGet');
export const sbInsert = notImplemented('sbInsert');
export const sbInsertIgnore = notImplemented('sbInsertIgnore');
export const sbPatch = notImplemented('sbPatch');
export const spotPhotoUrl = (p) => `stub://photo/${p}`;
export const SUPABASE_URL = 'stub://supabase';
