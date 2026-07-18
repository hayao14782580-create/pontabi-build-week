// Supabase REST + Storage helpers.
// Uses authenticated session token when available, falls back to anon key.

import { getAccessToken } from '../store/AuthStore';
import { supabase } from './supabaseClient';

const URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

export const SUPABASE_URL = URL;

// Public URL for a stored spot photo (spot-photos is a public bucket).
export function spotPhotoUrl(path: string): string {
  return `${URL}/storage/v1/object/public/spot-photos/${path}`;
}

// Get auth headers — uses session JWT when signed in, anon key otherwise.
async function authHeaders(forceRefresh = false): Promise<Record<string, string>> {
  if (forceRefresh) {
    // A 401 can happen when iOS resumes the app with an expired access token.
    // Supabase normally refreshes automatically, but explicitly refresh once
    // before retrying the request so durable jobs do not remain stuck.
    await supabase.auth.refreshSession().catch(() => {});
  }
  const token = await getAccessToken();
  return {
    apikey: ANON,
    Authorization: `Bearer ${token}`,
  };
}

// Authenticated requests get exactly one fresh-token retry on 401. Request
// bodies used here are strings or ArrayBuffers, both of which are replayable.
async function authFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const request = async (forceRefresh: boolean) => fetch(url, {
    ...init,
    headers: {
      ...(await authHeaders(forceRefresh)),
      ...(init.headers ?? {}),
    },
  });
  const first = await request(false);
  return first.status === 401 ? request(true) : first;
}

async function withTimeout<T>(timeoutMs: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await run(controller.signal);
  } finally {
    clearTimeout(timeout);
  }
}

// Thin REST GET against PostgREST. `query` is e.g. "spots?select=*".
export async function sbGet<T>(query: string): Promise<T> {
  const res = await authFetch(`${URL}/rest/v1/${query}`);
  if (!res.ok) throw new Error(`Supabase GET ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

// Upsert a single row (merge on primary key) into `table`.
export async function sbInsert(table: string, row: unknown): Promise<void> {
  const res = await authFetch(`${URL}/rest/v1/${table}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates',
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`Supabase POST ${res.status}: ${await res.text()}`);
}

// Insert a row, ignoring conflicts on `onConflict` columns.
export async function sbInsertIgnore(table: string, row: unknown, onConflict: string): Promise<void> {
  const res = await authFetch(`${URL}/rest/v1/${table}?on_conflict=${onConflict}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'resolution=ignore-duplicates',
    },
    body: JSON.stringify(row),
  });
  if (!res.ok) throw new Error(`Supabase POST ${res.status}: ${await res.text()}`);
}

// PATCH specific columns on a row matched by `filter` (e.g. "place_id=eq.X").
// Only columns allowed by RLS UPDATE grants should be patched.
export async function sbPatch(table: string, filter: string, data: Record<string, unknown>): Promise<void> {
  const res = await authFetch(`${URL}/rest/v1/${table}?${filter}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
    },
    body: JSON.stringify(data),
  });
  if (!res.ok) throw new Error(`Supabase PATCH ${res.status}: ${await res.text()}`);
  const rows = await res.json().catch(() => []);
  if (!Array.isArray(rows) || rows.length === 0) {
    throw new Error(`Supabase PATCH matched no ${table} rows`);
  }
}

export class PhotoPersistenceError extends Error {
  constructor(
    public readonly stage: 'download' | 'upload',
    message: string,
    public readonly status?: number,
  ) {
    super(message);
    this.name = 'PhotoPersistenceError';
  }
}

// Download a photo from `sourceUrl` and upload it to the spot-photos bucket.
// This is always a background best-effort task, so a stalled network request
// must settle and enter the durable retry path instead of hanging forever.
export async function uploadSpotPhoto(placeId: string, sourceUrl: string): Promise<string> {
  // Our own places-photo edge function requires a JWT. Only attach auth to
  // our own origin — never leak the token to external hosts.
  const isOwnOrigin = sourceUrl.startsWith(URL);
  let photoRes: Response;
  try {
    photoRes = await withTimeout(30_000, (signal) => isOwnOrigin
      ? authFetch(sourceUrl, { signal })
      : fetch(sourceUrl, { signal }));
  } catch (error) {
    console.warn('[uploadSpotPhoto] download', error);
    if (error instanceof PhotoPersistenceError) throw error;
    throw new PhotoPersistenceError('download', error instanceof Error ? error.message : 'photo download failed');
  }
  if (!photoRes.ok) {
    console.warn('[uploadSpotPhoto] fetch failed', photoRes.status, sourceUrl);
    throw new PhotoPersistenceError('download', `photo download failed (${photoRes.status})`, photoRes.status);
  }
  const buffer = await photoRes.arrayBuffer();

  const path = `${placeId}.jpg`;
  let uploadRes: Response;
  try {
    uploadRes = await withTimeout(30_000, (signal) => authFetch(`${URL}/storage/v1/object/spot-photos/${path}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'image/jpeg',
        'x-upsert': 'true',
      },
      body: buffer,
      signal,
    }));
  } catch (error) {
    console.warn('[uploadSpotPhoto] upload', error);
    if (error instanceof PhotoPersistenceError) throw error;
    throw new PhotoPersistenceError('upload', error instanceof Error ? error.message : 'photo upload failed');
  }
  if (!uploadRes.ok) {
    console.warn('[uploadSpotPhoto] upload failed', uploadRes.status, path);
    throw new PhotoPersistenceError('upload', `photo upload failed (${uploadRes.status})`, uploadRes.status);
  }
  return path;
}
