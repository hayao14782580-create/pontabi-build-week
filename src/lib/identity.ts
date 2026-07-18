// User identity for save tracking.
// Every user has a Supabase Auth uid (anonymous or promoted), so writes to
// spot_saves satisfy the RLS policy `user_id = auth.uid()::text`. There is no
// longer a device-id fallback: an un-RLS-matchable id would only produce rows
// the user can never read back.

import AsyncStorage from '@react-native-async-storage/async-storage';

import { ensureSession } from '../store/AuthStore';

const SEQ_KEY = 'pontabi.saveSeq';

// Returns the current auth uid, establishing an (anonymous) session if needed.
// Returns '' only when no session could be established (offline at first
// launch) — callers must skip the write and let the retry queue re-attempt it
// once a session exists.
export async function getUserId(): Promise<string> {
  const session = await ensureSession();
  return session?.user?.id ?? '';
}

// This device's running save count (1 on the first save, 2 on the next, ...).
export async function nextSaveSeq(): Promise<number> {
  const prev = parseInt((await AsyncStorage.getItem(SEQ_KEY)) ?? '0', 10) || 0;
  const next = prev + 1;
  await AsyncStorage.setItem(SEQ_KEY, String(next));
  return next;
}
