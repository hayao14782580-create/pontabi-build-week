// AdMob rewarded-ad server-side verification. Only a valid Google ECDSA
// signature can consume a nonce and grant a monthly allowance.

import { errorResponse, jsonResponse } from '../_shared/cors.ts';

const KEY_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
const DASHBOARD_TEST_USER = '00000000-0000-4000-8000-000000000001';
const DASHBOARD_TEST_NONCE = '00000000-0000-4000-8000-000000000002';

function matchesAdUnit(callbackValue: string, configuredValue: string): boolean {
  return callbackValue === configuredValue || callbackValue === configuredValue.split('/').pop();
}

function base64UrlBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - normalized.length % 4) % 4);
  return Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
}

function derToRaw(signature: Uint8Array): Uint8Array {
  if (signature[0] !== 0x30) throw new Error('invalid DER sequence');
  let offset = signature[1] & 0x80 ? 2 + (signature[1] & 0x7f) : 2;
  if (signature[offset++] !== 0x02) throw new Error('invalid DER r');
  const rLen = signature[offset++];
  let r = signature.slice(offset, offset + rLen); offset += rLen;
  if (signature[offset++] !== 0x02) throw new Error('invalid DER s');
  const sLen = signature[offset++];
  let s = signature.slice(offset, offset + sLen);
  while (r.length > 32 && r[0] === 0) r = r.slice(1);
  while (s.length > 32 && s[0] === 0) s = s.slice(1);
  const raw = new Uint8Array(64);
  raw.set(r, 32 - r.length);
  raw.set(s, 64 - s.length);
  return raw;
}

Deno.serve(async (req) => {
  if (req.method !== 'GET') return errorResponse('Method not allowed', 405);
  try {
    const url = new URL(req.url);
    const signatureAt = url.search.indexOf('&signature=');
    if (signatureAt < 0) return errorResponse('Missing signature', 400);
    const signedQuery = url.search.slice(1, signatureAt);
    const signature = url.searchParams.get('signature') ?? '';
    const keyId = url.searchParams.get('key_id') ?? '';
    const userId = url.searchParams.get('user_id') ?? '';
    const nonce = url.searchParams.get('custom_data') ?? '';
    const transactionId = url.searchParams.get('transaction_id') ?? '';
    const adUnit = url.searchParams.get('ad_unit') ?? '';
    if (!signature || !keyId) return errorResponse('Missing signature fields', 400);

    const keysRes = await fetch(KEY_URL);
    if (!keysRes.ok) return errorResponse('Unable to load verifier keys', 503);
    const keys = await keysRes.json() as { keys?: Array<{ keyId: number; base64: string }> };
    const match = keys.keys?.find((key) => String(key.keyId) === keyId);
    if (!match) {
      console.warn('admob-ssv unknown key', keyId);
      return errorResponse('Unknown key', 401);
    }

    const publicKey = await crypto.subtle.importKey(
      'spki',
      Uint8Array.from(atob(match.base64), (c) => c.charCodeAt(0)),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify'],
    );
    const rawSignature = derToRaw(base64UrlBytes(signature)).buffer as ArrayBuffer;
    const verifySignedContent = (content: string) => crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      publicKey,
      rawSignature,
      new TextEncoder().encode(content).buffer as ArrayBuffer,
    );

    // Google signs the UTF-8 reward item. Some edge proxies expose that same
    // request through req.url with non-ASCII values percent-encoded. Verify the
    // untouched query first, then the lossless decoded representation so both
    // transports remain cryptographically checked.
    const valid = await verifySignedContent(signedQuery)
      || (signedQuery.includes('%') && await verifySignedContent(decodeURIComponent(signedQuery)));
    if (!valid) {
      console.warn('admob-ssv invalid signature', keyId);
      return errorResponse('Invalid signature', 401);
    }

    // AdMob's dashboard verification is a signed request but has no real
    // pending reward nonce. Acknowledge the explicit test identifiers only
    // after Google's signature is valid, without granting any allowance.
    if (userId === DASHBOARD_TEST_USER && nonce === DASHBOARD_TEST_NONCE) {
      return jsonResponse({ ok: true, verified: true, test: true });
    }

    if (!userId || !nonce || !transactionId || !adUnit) {
      return errorResponse('Missing callback fields', 400);
    }

    const importUnit = Deno.env.get('ADMOB_REWARDED_IMPORT_IOS_ID') ?? '';
    const tripUnit = Deno.env.get('ADMOB_REWARDED_TRIP_IOS_ID') ?? '';
    const placement = matchesAdUnit(adUnit, importUnit)
      ? 'import'
      : matchesAdUnit(adUnit, tripUnit)
        ? 'trip'
        : null;
    if (!placement) return errorResponse('Unknown ad unit', 400);

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const grant = await fetch(`${supabaseUrl}/rest/v1/rpc/grant_verified_ad_reward`, {
      method: 'POST',
      headers: {
        apikey: serviceKey,
        Authorization: `Bearer ${serviceKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_nonce: nonce,
        p_user_id: userId,
        p_placement: placement,
        p_transaction_id: transactionId,
      }),
    });
    if (!grant.ok) return errorResponse(`Reward grant failed: ${await grant.text()}`, 500);
    return jsonResponse({ ok: await grant.json() });
  } catch (error) {
    console.error('admob-ssv error', error instanceof Error ? error.message : error);
    return errorResponse('Invalid callback', 400);
  }
});
