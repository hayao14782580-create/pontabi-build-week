// RevenueCat purchases layer.
//
// Wraps react-native-purchases and keeps the app's local plan state
// (usage.setActivePlan) in sync with the user's active entitlements.
//
// Safe by default: if EXPO_PUBLIC_REVENUECAT_IOS_KEY is unset, every function
// here is a no-op so the app runs in the simulator / dev without a StoreKit
// configuration and without crashing.

import { Platform } from 'react-native';
import Purchases, {
  LOG_LEVEL,
  type CustomerInfo,
  type PurchasesError,
  type PurchasesOffering,
  type PurchasesPackage,
} from 'react-native-purchases';

import { REVENUECAT_IOS_KEY, type BillingCycle, type PlanId } from '../config';
import { getAccessToken } from '../store/AuthStore';
import { markSubscriptionChecking, markSubscriptionReady } from './subscriptionStatus';
import { setActivePlan } from './usage';

// ── Plan / entitlement / package contract ────────────────────────────────────
//
// These identifiers MUST match what is configured in the RevenueCat dashboard
// and App Store Connect. See docs/REVENUECAT_SETUP.md.
//
// Entitlement IDs (RevenueCat → Entitlements):
export const ENTITLEMENTS = {
  premium: 'premium',
  premium_plus: 'premium_plus',
} as const;

// Package identifiers inside the "current" offering (RevenueCat → Offerings).
// Format: `${tier}_${period}` so it maps 1:1 with the paywall selection.
export type PaidTier = Exclude<PlanId, 'free'>;

export function packageIdFor(tier: PaidTier, period: BillingCycle): string {
  return `${tier}_${period}`; // e.g. premium_monthly, premium_plus_annual
}

// ── State ────────────────────────────────────────────────────────────────────

let configured = false;

/** True once Purchases.configure has run (i.e. a key was present). */
export function isPurchasesReady(): boolean {
  return configured;
}

function apiKey(): string {
  // Android key would go here once an Android RevenueCat app exists.
  return Platform.OS === 'ios' ? REVENUECAT_IOS_KEY : '';
}

// ── Entitlement → plan mapping ───────────────────────────────────────────────

function planFromCustomerInfo(info: CustomerInfo): PlanId {
  const active = info.entitlements.active;
  if (active[ENTITLEMENTS.premium_plus]) return 'premium_plus';
  if (active[ENTITLEMENTS.premium]) return 'premium';
  return 'free';
}

async function syncPlan(info: CustomerInfo): Promise<void> {
  try {
    await setActivePlan(planFromCustomerInfo(info));
  } catch (e) {
    console.warn('[purchases] failed to persist plan', e);
  }
}

async function syncServerSubscription(): Promise<void> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
  const anon = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
  if (!url || !anon) throw new Error('subscription sync backend is not configured');
  const token = await getAccessToken();
  const response = await fetch(`${url}/functions/v1/sync-revenuecat`, {
    method: 'POST',
    headers: {
      apikey: anon,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
  if (!response.ok) throw new Error(`subscription sync failed: ${response.status}`);
}

async function syncVerifiedPlan(info: CustomerInfo): Promise<void> {
  // Update local UI state first. The server reconciliation is still awaited
  // before the caller completes, but paid users must never flash Free/ad UI
  // while that network request is in flight.
  await syncPlan(info);
  try {
    await syncServerSubscription();
  } catch (error) {
    console.warn('[purchases] server entitlement sync failed', error);
  }
}

// ── Init ─────────────────────────────────────────────────────────────────────

/**
 * Configure the RevenueCat SDK. Call once, after the auth session is ready, so
 * the RevenueCat appUserID matches the Supabase auth.uid (keeps purchases
 * attributed across sign-in / reinstall). No-op when the key is unset.
 */
export async function initPurchases(appUserId?: string | null): Promise<void> {
  markSubscriptionChecking();
  const key = apiKey();
  if (!key) {
    markSubscriptionReady();
    return; // no key configured → safe no-op
  }

  // Already configured: just make sure we're logged in as the right user.
  if (configured) {
    try {
      const info = appUserId
        ? (await Purchases.logIn(appUserId)).customerInfo
        : await Purchases.getCustomerInfo();
      await syncVerifiedPlan(info);
    } catch (e) {
      console.warn('[purchases] logIn/refresh failed', e);
    } finally {
      markSubscriptionReady();
    }
    return;
  }

  try {
    Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.WARN : LOG_LEVEL.ERROR);
    Purchases.configure({ apiKey: key, appUserID: appUserId ?? undefined });
    configured = true;

    // Keep local plan state in sync whenever entitlements change (renewal,
    // expiry, purchase from another device, Ask-to-Buy approval, etc.).
    Purchases.addCustomerInfoUpdateListener((info) => {
      markSubscriptionChecking();
      void syncVerifiedPlan(info).finally(markSubscriptionReady);
    });

    // Pull the current state once at startup.
    const info = await Purchases.getCustomerInfo();
    await syncVerifiedPlan(info);
  } catch (e) {
    console.warn('[purchases] configure failed', e);
  } finally {
    markSubscriptionReady();
  }
}

// ── Offerings ────────────────────────────────────────────────────────────────

/** The current offering, or null when unavailable (no key / offline / error). */
export async function getCurrentOffering(): Promise<PurchasesOffering | null> {
  if (!configured) return null;
  try {
    const offerings = await Purchases.getOfferings();
    return offerings.current ?? null;
  } catch (e) {
    console.warn('[purchases] getOfferings failed', e);
    return null;
  }
}

/** Find the package for a given tier/period within an offering. */
export function findPackage(
  offering: PurchasesOffering | null,
  tier: PaidTier,
  period: BillingCycle,
): PurchasesPackage | null {
  if (!offering) return null;
  const id = packageIdFor(tier, period);
  return offering.availablePackages.find((p) => p.identifier === id) ?? null;
}

// ── Purchase / restore ───────────────────────────────────────────────────────

export type PurchaseResult =
  | { ok: true; plan: PlanId }
  | { ok: false; cancelled: boolean; message?: string };

/** Buy a package. Updates the active plan on success. */
export async function purchasePackage(pkg: PurchasesPackage): Promise<PurchaseResult> {
  try {
    const { customerInfo } = await Purchases.purchasePackage(pkg);
    const plan = planFromCustomerInfo(customerInfo);
    await syncVerifiedPlan(customerInfo);
    if (plan === 'free') {
      return { ok: false, cancelled: false, message: 'Purchase completed but entitlement is not active yet.' };
    }
    return { ok: true, plan };
  } catch (e) {
    const err = e as PurchasesError;
    if (err?.userCancelled) return { ok: false, cancelled: true };
    return { ok: false, cancelled: false, message: err?.message };
  }
}

/** Restore previous purchases. Updates the active plan on success. */
export async function restorePurchases(): Promise<PurchaseResult> {
  if (!configured) return { ok: false, cancelled: false };
  try {
    const info = await Purchases.restorePurchases();
    const plan = planFromCustomerInfo(info);
    await syncVerifiedPlan(info);
    if (plan === 'free') return { ok: false, cancelled: false };
    return { ok: true, plan };
  } catch (e) {
    const err = e as PurchasesError;
    return { ok: false, cancelled: false, message: err?.message };
  }
}
