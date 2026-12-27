// Node module-resolution hook that lets the stress test import the REAL engine
// source (src/lib/tripEngine.ts + src/data/spots.ts) under plain `node`,
// without dragging in react-native / supabase / async-storage.
//
// Usage:  node --import ./scripts/register-stubs.mjs scripts/tripEngineStressTest.ts
//
// It redirects the RN-/backend-coupled modules to lightweight stubs in
// scripts/stubs, and resolves Metro-style extensionless relative imports
// (e.g. `./geo`) to their `.ts` files, which bare Node type-stripping doesn't do.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const stubDir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'stubs');
const stubUrl = (name) => pathToFileURL(path.join(stubDir, name)).href;

export async function resolve(specifier, context, nextResolve) {
  // react-native (and its async-storage sibling) → stub
  if (
    specifier === 'react-native' ||
    specifier === '@react-native-async-storage/async-storage'
  ) {
    return { url: stubUrl('react-native.mjs'), shortCircuit: true };
  }

  // Resolve extensionless relative imports to .ts, since bare Node type
  // stripping requires explicit extensions.
  if (specifier.startsWith('.') && !/\.[mc]?[jt]sx?$/.test(specifier)) {
    const base = fileURLToPath(new URL(specifier, context.parentURL));
    for (const cand of [`${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
      if (existsSync(cand)) {
        specifier = pathToFileURL(cand).href;
        break;
      }
    }
  }

  const resolved = await nextResolve(specifier, context);

  // Redirect the backend-coupled source modules to their stubs.
  if (resolved.url.endsWith('/src/lib/supabase.ts')) {
    return { url: stubUrl('supabase.mjs'), shortCircuit: true };
  }
  if (resolved.url.endsWith('/src/lib/identity.ts')) {
    return { url: stubUrl('identity.mjs'), shortCircuit: true };
  }
  if (resolved.url.endsWith('/src/store/AuthStore.tsx')) {
    return { url: stubUrl('auth-store.mjs'), shortCircuit: true };
  }
  return resolved;
}
