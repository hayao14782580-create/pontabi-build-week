// Shared CORS headers + auth verification for all Edge Functions.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export function corsResponse() {
  return new Response('ok', { headers: corsHeaders });
}

export function jsonResponse(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

export function errorResponse(message: string, status = 400) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

// Per-IP sliding-window rate limiter (in-memory, per-isolate).
// NOTE: state resets on cold start — accepted; this is a best-effort cost guard, not a hard quota.
const _ipHits = new Map<string, number[]>();

export function ipRateLimited(req: Request, opts: { max: number; windowMs: number }): boolean {
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ?? 'unknown';
  const now = Date.now();
  const hits = (_ipHits.get(ip) ?? []).filter((t) => now - t < opts.windowMs);
  hits.push(now);
  _ipHits.set(ip, hits);
  // Prune map when it grows too large to prevent unbounded memory growth.
  if (_ipHits.size > 10_000) {
    for (const [k, v] of _ipHits) {
      if (v.every((t) => now - t >= opts.windowMs)) _ipHits.delete(k);
    }
  }
  return hits.length > opts.max;
}

// Verify JWT from Authorization header. Returns the user or null.
// Accepts both anon and authenticated JWTs — Supabase validates the signature.
export async function verifyAuth(req: Request): Promise<{ userId: string | null; role: string }> {
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return { userId: null, role: 'anon' };

  const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

  if (!supabaseUrl || !serviceKey) return { userId: null, role: 'anon' };

  try {
    const supabase = createClient(supabaseUrl, serviceKey);
    const token = authHeader.replace('Bearer ', '');
    const { data: { user }, error } = await supabase.auth.getUser(token);

    if (error || !user) {
      // Token is valid but not an authenticated user (anon key)
      return { userId: null, role: 'anon' };
    }

    return { userId: user.id, role: 'authenticated' };
  } catch {
    return { userId: null, role: 'anon' };
  }
}
