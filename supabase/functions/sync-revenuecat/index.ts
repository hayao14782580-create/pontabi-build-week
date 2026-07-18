// Authenticated RevenueCat reconciliation. The app calls this after startup,
// purchase, and restore so Supabase never trusts a client-supplied plan name.

import { corsResponse, errorResponse, jsonResponse, verifyAuth } from '../_shared/cors.ts';

type RcEntitlement = { expires_date?: string | null };

function isActive(entitlement: RcEntitlement | undefined): boolean {
  if (!entitlement) return false;
  if (!entitlement.expires_date) return true;
  return Date.parse(entitlement.expires_date) > Date.now();
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return corsResponse();
  if (req.method !== 'POST') return errorResponse('Method not allowed', 405);

  const auth = await verifyAuth(req);
  if (auth.role !== 'authenticated' || !auth.userId) return errorResponse('Unauthorized', 401);

  const revenueCatSecret = Deno.env.get('REVENUECAT_SECRET_API_KEY') ?? '';
  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!revenueCatSecret || !supabaseUrl || !serviceKey) return errorResponse('Server misconfigured', 500);

  const rc = await fetch(`https://api.revenuecat.com/v1/subscribers/${encodeURIComponent(auth.userId)}`, {
    headers: { Authorization: `Bearer ${revenueCatSecret}`, Accept: 'application/json' },
  });
  if (!rc.ok) return errorResponse('RevenueCat lookup failed', 502);

  const payload = await rc.json() as { subscriber?: { entitlements?: Record<string, RcEntitlement> } };
  const entitlements = payload.subscriber?.entitlements ?? {};
  const plus = entitlements.premium_plus;
  const premium = entitlements.premium;
  const plan = isActive(plus) ? 'premium_plus' : isActive(premium) ? 'premium' : 'free';
  const activeEntitlement = plan === 'premium_plus' ? plus : plan === 'premium' ? premium : undefined;
  const expiresAt = activeEntitlement?.expires_date ?? null;

  const upsert = await fetch(`${supabaseUrl}/rest/v1/subscription_entitlements?on_conflict=user_id`, {
    method: 'POST',
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      'Content-Type': 'application/json',
      Prefer: 'resolution=merge-duplicates,return=minimal',
    },
    body: JSON.stringify({
      user_id: auth.userId,
      plan,
      expires_at: expiresAt,
      updated_at: new Date().toISOString(),
    }),
  });
  if (!upsert.ok) return errorResponse(`Entitlement sync failed: ${await upsert.text()}`, 500);
  return jsonResponse({ plan, expiresAt });
});

