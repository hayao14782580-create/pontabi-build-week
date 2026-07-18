// RevenueCat webhook receiver. Configure the same authorization value in the
// RevenueCat dashboard and the REVENUECAT_WEBHOOK_AUTH Supabase secret.

import { errorResponse, jsonResponse } from '../_shared/cors.ts';

type RcEvent = {
  type?: string;
  app_user_id?: string;
  entitlement_ids?: string[];
  expiration_at_ms?: number | null;
};

const SUPABASE_USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);
  const expected = Deno.env.get('REVENUECAT_WEBHOOK_AUTH') ?? '';
  if (!expected || req.headers.get('Authorization') !== expected) return errorResponse('Unauthorized', 401);

  const body = await req.json().catch(() => null) as { event?: RcEvent } | null;
  const event = body?.event;
  if (!event?.app_user_id) return errorResponse('Invalid event', 400);

  // RevenueCat's dashboard test uses a placeholder such as
  // "test-app-user-id". Pontabi deliberately keys entitlements by the
  // Supabase auth UUID, so acknowledge non-app test/anonymous identifiers
  // without attempting an invalid UUID insert.
  if (!SUPABASE_USER_ID.test(event.app_user_id)) {
    return jsonResponse({ ok: true, type: event.type, ignored: 'non-supabase-user-id' });
  }

  const ids = event.entitlement_ids ?? [];
  const expiresAt = event.expiration_at_ms ? new Date(event.expiration_at_ms).toISOString() : null;
  const stillActive = expiresAt === null || Date.parse(expiresAt) > Date.now();
  const plan = stillActive && ids.includes('premium_plus')
    ? 'premium_plus'
    : stillActive && ids.includes('premium')
      ? 'premium'
      : 'free';

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!supabaseUrl || !serviceKey) return errorResponse('Server misconfigured', 500);

  // The RevenueCat dashboard also generates a random UUID for test events.
  // Only persist entitlements for a real Pontabi/Supabase auth user; acknowledge
  // synthetic or already-deleted users so RevenueCat does not retry forever.
  const userLookup = await fetch(`${supabaseUrl}/auth/v1/admin/users/${event.app_user_id}`, {
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
    },
  });
  if (userLookup.status === 404) {
    return jsonResponse({ ok: true, type: event.type, ignored: 'unknown-supabase-user' });
  }
  if (!userLookup.ok) return errorResponse(`User lookup failed: ${userLookup.status}`, 500);

  const upsert = await fetch(`${supabaseUrl}/rest/v1/subscription_entitlements?on_conflict=user_id`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({
      user_id: event.app_user_id,
      plan,
      expires_at: plan === 'free' ? null : expiresAt,
      updated_at: new Date().toISOString(),
    }),
  });
  if (!upsert.ok) return errorResponse(`Webhook sync failed: ${await upsert.text()}`, 500);
  return jsonResponse({ ok: true, type: event.type, plan });
});
