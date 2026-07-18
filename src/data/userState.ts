// Cloud backup/restore of user state.
//
// PRIVACY: The payload (including notes) lives in the user's own RLS-protected
// row (user_id = auth.uid()). No other user can read it. This is a deliberate
// product decision: notes must never be shared.

import { getUserId } from '../lib/identity';
import { sbGet, sbInsert } from '../lib/supabase';

type UserStateRow = {
  user_id: string;
  payload: Record<string, unknown>;
  updated_at: string;
};

/**
 * Upsert the user's state payload. No-op if no auth session exists.
 * Uses merge-duplicates (sbInsert) so the first write is an INSERT and
 * subsequent writes UPDATE the same row.
 */
export async function pushUserState(payload: object): Promise<void> {
  const userId = await getUserId();
  if (!userId) return; // anonymous offline — skip
  await sbInsert('user_state', {
    user_id: userId,
    payload,
    updated_at: new Date().toISOString(),
  });
}

/**
 * Pull the user's state payload from the server. Returns null if no row
 * exists or no auth session.
 */
export async function pullUserState(): Promise<Record<string, unknown> | null> {
  const userId = await getUserId();
  if (!userId) return null;
  const rows = await sbGet<UserStateRow[]>(
    `user_state?user_id=eq.${encodeURIComponent(userId)}&select=payload`,
  );
  if (rows.length === 0) return null;
  return rows[0].payload;
}

/**
 * Fallback for pre-sync users: fetch place_ids from spot_saves so we can
 * rebuild savedSpotIds even without a user_state row.
 */
export async function fetchMySavedPlaceIds(): Promise<string[]> {
  const userId = await getUserId();
  if (!userId) return [];
  const rows = await sbGet<{ place_id: string }[]>(
    `spot_saves?user_id=eq.${encodeURIComponent(userId)}&select=place_id`,
  );
  return rows.map((r) => r.place_id);
}
