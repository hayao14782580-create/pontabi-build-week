// Map engine switch. Apple Maps stays as the safe default and can be restored
// any time by flipping this back to 'apple'. 'maplibre' renders the OSM-based
// MapLibre map (free, fully restyleable — used to chase the editorial v2 look).
export const MAP_ENGINE: 'apple' | 'maplibre' = 'apple';

// ── Subscription plans ──────────────────────────────────────────────────────

export type PlanId = 'free' | 'premium' | 'premium_plus';
export type BillingCycle = 'monthly' | 'annual';

export type PlanDef = {
  id: PlanId;
  importsPerMonth: number | null; // null = unlimited
  tripsPerMonth: number | null;

  pricing: Record<BillingCycle, number>; // yen per period (0 = free)
};

// ── 6 price points ──────────────────────────────────────────────────────────
//
//  Free        ¥0/月    ¥0/年
//  Premium     ¥680/月  ¥6,800/年  (≒¥567/月 — 17% OFF)
//  Premium+    ¥980/月  ¥9,800/年  (≒¥817/月 — 17% OFF)

export const PLANS: Record<PlanId, PlanDef> = {
  free: {
    id: 'free',
    importsPerMonth: 7,
    tripsPerMonth: 2,
    pricing: { monthly: 0, annual: 0 },
  },
  premium: {
    id: 'premium',
    // Paid allowance granted from the moment Premium starts this month.
    importsPerMonth: 100,
    tripsPerMonth: 15,
    pricing: { monthly: 680, annual: 6800 },
  },
  premium_plus: {
    id: 'premium_plus',
    importsPerMonth: null,
    tripsPerMonth: null,
    pricing: { monthly: 980, annual: 9800 },
  },
};

// Convenience: default plan limits (used when no subscription is active).
export const FREE_IMPORTS = PLANS.free.importsPerMonth!;
export const FREE_TRIPS = PLANS.free.tripsPerMonth!;
export const FREE_MAX_IMPORTS_WITH_ADS = 50;
export const FREE_MAX_TRIPS_WITH_ADS = 5;
export const PREMIUM_ADDED_IMPORTS = 100;
export const PREMIUM_ADDED_TRIPS = 15;

// ── RevenueCat ───────────────────────────────────────────────────────────────
// Public SDK key for the iOS RevenueCat app. Loaded from the environment so it
// never lands in the repo. When empty, the purchases layer is a safe no-op
// (dev/simulator without a configured key won't crash).
export const REVENUECAT_IOS_KEY = process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY ?? '';
