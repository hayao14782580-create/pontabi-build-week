// Edge Function: Delete the calling user's account and associated data.
// App Store Guideline 5.1.1(v) requires apps to offer account deletion.
//
// Flow:
//   1. verifyAuth → require authenticated role
//   2. Delete user's rows from spot_saves (user_id = uid)
//   3. Delete user's rows from user_state (user_id = uid)
//   4. Delete user's rows from usage_counters (user_id = uid)
//   5. Delete user's rows from source_reports (reporter_id = uid)
//   6. Delete the auth user via GoTrue admin API
//   7. Return { ok: true }
//
// Any failure stops before step 6: once the login is gone, nobody can delete
// what is left. Every step is safe to repeat, so the user can simply retry.
//
// Does NOT delete public.spots rows or storage photos (communal data).

import { corsHeaders, corsResponse, errorResponse, jsonResponse, verifyAuth } from '../_shared/cors.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated' || !auth.userId) {
    return errorResponse('Unauthorized', 401);
  }

  const uid = auth.userId;
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

  if (!supabaseUrl || !serviceKey) {
    return errorResponse('Server misconfigured', 500);
  }

  const serviceHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
    'Content-Type': 'application/json',
  };

  try {
    // 1. Delete spot_saves (user_id is text, auth.uid() is uuid — compare as text)
    const savesDel = await fetch(
      `${supabaseUrl}/rest/v1/spot_saves?user_id=eq.${uid}`,
      { method: 'DELETE', headers: { ...serviceHeaders, Prefer: 'return=minimal' } },
    );
    if (!savesDel.ok) {
      console.error('delete spot_saves failed:', savesDel.status, await savesDel.text());
      return errorResponse('Failed to delete account data', 500);
    }

    // 2. Delete user_state (user_id is text)
    const userStateDel = await fetch(
      `${supabaseUrl}/rest/v1/user_state?user_id=eq.${uid}`,
      { method: 'DELETE', headers: { ...serviceHeaders, Prefer: 'return=minimal' } },
    );
    if (!userStateDel.ok) {
      console.error('delete user_state failed:', userStateDel.status, await userStateDel.text());
      return errorResponse('Failed to delete account data', 500);
    }

    // 4. Delete usage_counters (user_id is uuid)
    const usageDel = await fetch(
      `${supabaseUrl}/rest/v1/usage_counters?user_id=eq.${uid}`,
      { method: 'DELETE', headers: { ...serviceHeaders, Prefer: 'return=minimal' } },
    );
    if (!usageDel.ok) {
      console.error('delete usage_counters failed:', usageDel.status, await usageDel.text());
      return errorResponse('Failed to delete account data', 500);
    }

    // 5. Delete source_reports (reporter_id is text)
    const reportsDel = await fetch(
      `${supabaseUrl}/rest/v1/source_reports?reporter_id=eq.${uid}`,
      { method: 'DELETE', headers: { ...serviceHeaders, Prefer: 'return=minimal' } },
    );
    if (!reportsDel.ok) {
      console.error('delete source_reports failed:', reportsDel.status, await reportsDel.text());
      return errorResponse('Failed to delete account data', 500);
    }

    // 6. Delete the auth user via GoTrue admin API
    const authDel = await fetch(
      `${supabaseUrl}/auth/v1/admin/users/${uid}`,
      { method: 'DELETE', headers: serviceHeaders },
    );
    if (!authDel.ok) {
      const body = await authDel.text();
      console.error('delete auth user failed:', authDel.status, body);
      return errorResponse(`Failed to delete auth user: ${body}`, 500);
    }

    // 7.
    return jsonResponse({ ok: true });
  } catch (e) {
    console.error('delete-account error:', e);
    return errorResponse('Internal error', 500);
  }
});
