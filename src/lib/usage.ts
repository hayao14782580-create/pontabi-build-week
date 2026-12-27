// Usage tracking: count imports and trip creations per calendar month.
//
// The source of truth is the DB (public.usage_counters + the SECURITY DEFINER
// function increment_usage). The month boundary is decided by the SERVER clock,
// so the free tier can no longer be reset by moving the device clock or
// reinstalling the app.
//
// AsyncStorage is used only as (a) a read cache so the UI has an instant value,
// and (b) an offline fallback. When the server is unreachable we count into a
// local "pending" bucket, still capped at the plan limit so an offline user
// cannot import without bound, and flush that bucket to the server on the next
// successful call.

import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  FREE_MAX_IMPORTS_WITH_ADS,
  FREE_MAX_TRIPS_WITH_ADS,
  PLANS,
  type PlanId,
} from '../config';
import { getAccessToken } from '../store/AuthStore';
import { waitForSubscriptionReady } from './subscriptionStatus';

const USAGE_KEY = 'pontabi.usage';
const PLAN_KEY = 'pontabi.activePlan';

const SUPABASE_URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

// ── Active plan management ──────────────────────────────────────────────────
// Returns the user's current plan. Reads from AsyncStorage (set by StoreKit /
// RevenueCat purchase flow). Defaults to 'free'. Unchanged from before.

let _cachedPlan: PlanId | null = null;
const planListeners = new Set<(plan: PlanId) => void>();

export function subscribeActivePlan(listener: (plan: PlanId) => void): () => void {
  planListeners.add(listener);
  void getActivePlan().then(listener);
  return () => planListeners.delete(listener);
}

export async function getActivePlan(): Promise<PlanId> {
  if (_cachedPlan) return _cachedPlan;
  try {
    const stored = await AsyncStorage.getItem(PLAN_KEY);
    if (stored && (stored === 'free' || stored === 'premium' || stored === 'premium_plus')) {
      _cachedPlan = stored;
      return stored;
    }
  } catch {
    // corrupt — default to free
  }
  _cachedPlan = 'free';
  return 'free';
}

// Called by StoreKit / RevenueCat purchase flow to update the active plan.
export async function setActivePlan(planId: PlanId): Promise<void> {
  const previousPlan = await getActivePlan();
  // Publish the verified entitlement immediately so ad UI disappears before
  // slower allowance/server synchronization finishes.
  _cachedPlan = planId;
  await AsyncStorage.setItem(PLAN_KEY, planId);
  planListeners.forEach((listener) => listener(planId));

  if (planId === 'premium') {
    const c = await loadCache();
    try {
      // Usage recorded offline while still on Free must be counted before the
      // Premium activation snapshot, otherwise it would consume paid slots.
      if (previousPlan === 'free') await flushPending(c, 'free');
      const rows = await rpc<UsageRow[]>('activate_premium_allowance', {});
      if (rows[0]) applyServer(c, rows[0]);
    } catch {
      // Purchase requires a network connection, but keep a conservative
      // snapshot fallback so the newly purchased allowance also works if the
      // usage endpoint is temporarily unavailable.
      await syncGet(c);
      if (c.premiumStartImports === null) c.premiumStartImports = effImports(c);
      if (c.premiumStartTrips === null) c.premiumStartTrips = effTrips(c);
    }
    await saveCache(c);
  }
}

// ── Limits for current plan ─────────────────────────────────────────────────
// Kept in sync with the server-side quota_limit() SQL function.

function limitsFor(planId: PlanId) {
  const plan = PLANS[planId];
  return {
    imports: plan.importsPerMonth, // number | null (null = unlimited)
    trips: plan.tripsPerMonth,
  };
}

// ── Serialise record operations ──────────────────────────────────────────────
// A promise-chain mutex so concurrent record calls can't both read-modify-write
// the local cache and lose an increment. (The server is atomic on its own; this
// protects the local pending bucket.)
let _lock: Promise<void> = Promise.resolve();
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const next = _lock.then(fn, fn);
  _lock = next.then(() => {}, () => {});
  return next;
}

// ── Local cache / offline bucket ─────────────────────────────────────────────

type UsageCache = {
  period: string; // server period ('YYYY-MM-DD'), or a device-derived fallback
  imports: number; // server-confirmed count for `period`
  trips: number; // server-confirmed count for `period`
  pendingImports: number; // recorded offline, not yet flushed to the server
  pendingTrips: number;
  rewardedImports: number; // extra monthly allowance earned from rewarded ads
  rewardedTrips: number; // extra monthly trip creations earned from rewarded ads
  premiumStartImports: number | null; // usage count when Premium first activated this month
  premiumStartTrips: number | null;
};

const EMPTY_CACHE: UsageCache = {
  period: '',
  imports: 0,
  trips: 0,
  pendingImports: 0,
  pendingTrips: 0,
  rewardedImports: 0,
  rewardedTrips: 0,
  premiumStartImports: null,
  premiumStartTrips: null,
};

// First day of the current month per the device clock. Used ONLY as an offline
// fallback boundary; the authoritative boundary comes from the server.
function deviceMonthFirst(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

async function loadCache(): Promise<UsageCache> {
  try {
    const raw = await AsyncStorage.getItem(USAGE_KEY);
    if (raw) {
      const c = JSON.parse(raw) as Partial<UsageCache>;
      if (typeof c.period === 'string') {
        return {
          period: c.period,
          imports: Number(c.imports) || 0,
          trips: Number(c.trips) || 0,
          pendingImports: Number(c.pendingImports) || 0,
          pendingTrips: Number(c.pendingTrips) || 0,
          rewardedImports: Number(c.rewardedImports) || 0,
          rewardedTrips: Number(c.rewardedTrips) || 0,
          premiumStartImports: typeof c.premiumStartImports === 'number' ? c.premiumStartImports : null,
          premiumStartTrips: typeof c.premiumStartTrips === 'number' ? c.premiumStartTrips : null,
        };
      }
    }
  } catch {
    // corrupt — reset
  }
  return { ...EMPTY_CACHE };
}

async function saveCache(c: UsageCache): Promise<void> {
  await AsyncStorage.setItem(USAGE_KEY, JSON.stringify(c));
}

// Roll the cache over to a new period, dropping stale pending counts. Pending
// counts from a previous month were never synced and are intentionally
// forgiven rather than carried across the boundary.
function rollTo(c: UsageCache, period: string): void {
  if (c.period !== period) {
    c.period = period;
    c.imports = 0;
    c.trips = 0;
    c.pendingImports = 0;
    c.pendingTrips = 0;
    c.rewardedImports = 0;
    c.rewardedTrips = 0;
    c.premiumStartImports = null;
    c.premiumStartTrips = null;
  }
}

// ── Server RPC ───────────────────────────────────────────────────────────────

type IncrRow = { allowed: boolean; imports: number; trips: number; period: string };
type UsageRow = {
  imports: number;
  trips: number;
  rewarded_imports: number;
  rewarded_trips: number;
  premium_start_imports?: number | null;
  premium_start_trips?: number | null;
  period: string;
};
async function rpc<T>(fn: string, body: Record<string, unknown>): Promise<T> {
  if (!SUPABASE_URL) throw new Error('usage: no backend configured');
  const token = await getAccessToken();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: ANON,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`usage rpc ${fn} ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

// SETOF-returning functions come back as a JSON array; take the first row.
async function rpcIncrement(kind: 'import' | 'trip', plan: PlanId): Promise<IncrRow> {
  const rows = await rpc<IncrRow[]>('increment_usage', { p_kind: kind, p_plan: plan });
  const r = rows[0];
  if (!r) throw new Error('usage: empty increment_usage response');
  return r;
}

async function rpcGetUsage(): Promise<UsageRow> {
  const rows = await rpc<UsageRow[]>('get_usage', {});
  const r = rows[0];
  if (!r) throw new Error('usage: empty get_usage response');
  return r;
}

// Apply a server response to the cache. If the server month differs from the
// cached one, roll over (which clears pending) before adopting the counts.
function applyServer(c: UsageCache, r: { imports: number; trips: number; period: string; rewarded_imports?: number; rewarded_trips?: number; premium_start_imports?: number | null; premium_start_trips?: number | null }): void {
  if (c.period !== r.period) {
    rollTo(c, r.period);
  }
  c.imports = r.imports;
  c.trips = r.trips;
  if (typeof r.rewarded_imports === 'number') c.rewardedImports = r.rewarded_imports;
  if (typeof r.rewarded_trips === 'number') c.rewardedTrips = r.rewarded_trips;
  if (r.premium_start_imports === null || typeof r.premium_start_imports === 'number') c.premiumStartImports = r.premium_start_imports;
  if (r.premium_start_trips === null || typeof r.premium_start_trips === 'number') c.premiumStartTrips = r.premium_start_trips;
}

// Flush the offline bucket to the server, one unit at a time so each is checked
// against the live quota. Throws on network failure (leaving pending intact).
async function flushPending(c: UsageCache, plan: PlanId): Promise<void> {
  let guard = 0;
  while ((c.pendingImports > 0 || c.pendingTrips > 0) && guard < 500) {
    guard += 1;
    const kind: 'import' | 'trip' = c.pendingImports > 0 ? 'import' : 'trip';
    const r = await rpcIncrement(kind, plan);
    if (c.period !== r.period) {
      // Month rolled over on the server: the pending units belonged to the old
      // period. Adopt the fresh counts and drop the stale pending.
      applyServer(c, r);
      return;
    }
    c.imports = r.imports;
    c.trips = r.trips;
    if (kind === 'import') c.pendingImports = Math.max(0, c.pendingImports - 1);
    else c.pendingTrips = Math.max(0, c.pendingTrips - 1);
    if (!r.allowed) {
      // Server quota reached: the rest of this kind can't be flushed. Drop it
      // (the user was already over the limit; nothing more to record).
      if (kind === 'import') c.pendingImports = 0;
      else c.pendingTrips = 0;
    }
  }
}

// Best-effort refresh of the cache from the server. Never throws.
async function syncGet(c: UsageCache): Promise<void> {
  try {
    const r = await rpcGetUsage();
    applyServer(c, r);
    await saveCache(c);
  } catch {
    // Offline: keep the cached values. Use the device month only to detect a
    // local rollover so stale counts don't linger across a month boundary.
    if (c.period === '') {
      rollTo(c, deviceMonthFirst());
      await saveCache(c);
    }
  }
}

// Effective (chargeable) count = server-confirmed + not-yet-flushed pending.
function effImports(c: UsageCache): number {
  return c.imports + c.pendingImports;
}
function effTrips(c: UsageCache): number {
  return c.trips + c.pendingTrips;
}

function effectiveLimit(plan: PlanId, kind: 'import' | 'trip', c: UsageCache): number | null {
  const base = kind === 'import' ? limitsFor(plan).imports : limitsFor(plan).trips;
  if (base === null) return null;
  if (plan === 'free') return base + (kind === 'import' ? c.rewardedImports : c.rewardedTrips);
  if (plan === 'premium') return base + (kind === 'import' ? (c.premiumStartImports ?? 0) : (c.premiumStartTrips ?? 0));
  return base;
}

// Shared record path for both kinds.
function record(kind: 'import' | 'trip'): Promise<boolean> {
  return withLock(async () => {
    await waitForSubscriptionReady();
    const plan = await getActivePlan();
    const c = await loadCache();
    const limit = effectiveLimit(plan, kind, c);

    // Online path: flush any backlog, then record atomically on the server.
    try {
      await flushPending(c, plan);
      const r = await rpcIncrement(kind, plan);
      applyServer(c, r);
      await saveCache(c);
      return r.allowed;
    } catch {
      // Offline path: enforce a conservative local cap, then queue for sync.
      rollTo(c, c.period === '' ? deviceMonthFirst() : c.period);
      const eff = kind === 'import' ? effImports(c) : effTrips(c);
      if (limit !== null && eff >= limit) {
        await saveCache(c);
        return false;
      }
      if (kind === 'import') c.pendingImports += 1;
      else c.pendingTrips += 1;
      await saveCache(c);
      return true;
    }
  });
}

// ── Public API (signatures unchanged) ────────────────────────────────────────

/** Get current month's usage counts. */
export async function getUsage(): Promise<{ imports: number; trips: number }> {
  await waitForSubscriptionReady();
  const c = await loadCache();
  await syncGet(c);
  return { imports: effImports(c), trips: effTrips(c) };
}

/** Check if the user can perform an import. */
export async function canImport(): Promise<boolean> {
  await waitForSubscriptionReady();
  const plan = await getActivePlan();
  const baseLimit = limitsFor(plan).imports;
  if (baseLimit === null) return true; // unlimited
  const c = await loadCache();
  await syncGet(c);
  const limit = effectiveLimit(plan, 'import', c);
  if (limit === null) return true; // unlimited
  return effImports(c) < limit;
}

/** Check if the user can create a trip. */
export async function canCreateTrip(): Promise<boolean> {
  await waitForSubscriptionReady();
  const plan = await getActivePlan();
  const baseLimit = limitsFor(plan).trips;
  if (baseLimit === null) return true;
  const c = await loadCache();
  await syncGet(c);
  const limit = effectiveLimit(plan, 'trip', c);
  if (limit === null) return true;
  return effTrips(c) < limit;
}

/** Record one import usage. Returns false if the limit is exceeded. */
export function recordImport(): Promise<boolean> {
  return record('import');
}

/** Record one trip creation. Returns false if the limit is exceeded. */
export function recordTrip(): Promise<boolean> {
  return record('trip');
}

/** Remaining imports this month. -1 = unlimited. */
export async function remainingImports(): Promise<number> {
  await waitForSubscriptionReady();
  const plan = await getActivePlan();
  const c = await loadCache();
  await syncGet(c);
  const limit = effectiveLimit(plan, 'import', c);
  if (limit === null) return -1;
  return Math.max(0, limit - effImports(c));
}

/** Whether a Free user can earn another import reward before the monthly ad ceiling. */
export async function canWatchRewardedImport(): Promise<boolean> {
  await waitForSubscriptionReady();
  if (await getActivePlan() !== 'free') return false;
  const c = await loadCache();
  await syncGet(c);
  const currentAllowance = PLANS.free.importsPerMonth! + c.rewardedImports;
  const nextAllowance = Math.min(FREE_MAX_IMPORTS_WITH_ADS, currentAllowance + 3);
  // Never charge the user an ad that would still leave them unable to import
  // (possible after a paid plan expires mid-month).
  return nextAllowance > effImports(c);
}

/** Add import allowance after a rewarded video is completed. */
export function grantRewardedImports(amount = 3): Promise<number> {
  return withLock(async () => {
    const plan = await getActivePlan();
    if (plan !== 'free') return remainingImports();
    const c = await loadCache();
    // The server clamps at the monthly ad ceiling, so the last ad can grant less.
    const target = Math.min(
      c.rewardedImports + amount,
      FREE_MAX_IMPORTS_WITH_ADS - PLANS.free.importsPerMonth!,
    );
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await syncGet(c);
      if (c.rewardedImports >= target) {
        return Math.max(0, PLANS.free.importsPerMonth! + c.rewardedImports - effImports(c));
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('usage: verified import reward timed out');
  });
}

/** Add trip creation allowance after a rewarded video is completed. */
export function grantRewardedTrips(amount = 1): Promise<number> {
  return withLock(async () => {
    const plan = await getActivePlan();
    if (plan !== 'free') return remainingTrips();
    const c = await loadCache();
    const before = c.rewardedTrips;
    for (let attempt = 0; attempt < 20; attempt += 1) {
      await syncGet(c);
      if (c.rewardedTrips >= before + amount) {
        return Math.max(0, PLANS.free.tripsPerMonth! + c.rewardedTrips - effTrips(c));
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    throw new Error('usage: verified trip reward timed out');
  });
}

/** Whether a Free user can earn another trip reward before the monthly ad ceiling. */
export async function canWatchRewardedTrip(): Promise<boolean> {
  await waitForSubscriptionReady();
  if (await getActivePlan() !== 'free') return false;
  const c = await loadCache();
  await syncGet(c);
  const currentAllowance = PLANS.free.tripsPerMonth! + c.rewardedTrips;
  const nextAllowance = Math.min(FREE_MAX_TRIPS_WITH_ADS, currentAllowance + 1);
  return nextAllowance > effTrips(c);
}

/** Remaining trip creations this month. -1 = unlimited. */
export async function remainingTrips(): Promise<number> {
  await waitForSubscriptionReady();
  const plan = await getActivePlan();
  const c = await loadCache();
  await syncGet(c);
  const limit = effectiveLimit(plan, 'trip', c);
  if (limit === null) return -1;
  return Math.max(0, limit - effTrips(c));
}
