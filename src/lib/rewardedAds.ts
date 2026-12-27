import { Platform } from 'react-native';

import { getAccessToken } from '../store/AuthStore';
import { supabase } from './supabaseClient';

export type RewardedAdResult = 'earned' | 'closed' | 'unavailable';
export type RewardedAdPlacement = 'import' | 'trip';

const IOS_REWARDED_IDS: Record<RewardedAdPlacement, string> = {
  import: process.env.EXPO_PUBLIC_ADMOB_REWARDED_IMPORT_IOS_ID
    ?? 'ca-app-pub-7371980802169343/2741425979',
  trip: process.env.EXPO_PUBLIC_ADMOB_REWARDED_TRIP_IOS_ID
    ?? 'ca-app-pub-7371980802169343/7401203205',
};

let initialization: Promise<boolean> | null = null;

async function createRewardNonce(placement: RewardedAdPlacement): Promise<{ nonce: string; userId: string } | null> {
  try {
    const [{ data }, token] = await Promise.all([supabase.auth.getUser(), getAccessToken()]);
    const userId = data.user?.id;
    const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
    const anon = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
    if (!userId || !url || !anon) return null;
    const response = await fetch(`${url}/rest/v1/rpc/create_rewarded_ad_nonce`, {
      method: 'POST',
      headers: {
        apikey: anon,
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ p_placement: placement }),
    });
    if (!response.ok) {
      console.warn('[rewardedAds] nonce request failed', response.status);
      return null;
    }
    const nonce = await response.json();
    return typeof nonce === 'string' ? { nonce, userId } : null;
  } catch {
    return null;
  }
}

async function initializeAds(): Promise<boolean> {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return false;
  if (initialization) return initialization;

  initialization = (async () => {
    try {
      const { AdsConsent, default: mobileAds } = await import('react-native-google-mobile-ads');
      // UMP displays a consent form only where regulations require one. Ads
      // remain non-personalized below, so Pontabi does not request IDFA access.
      await AdsConsent.gatherConsent().catch(() => null);
      const testDeviceIdentifiers = process.env.EXPO_PUBLIC_ADMOB_TEST_DEVICE_IDS
        ?.split(',')
        .map((id: string) => id.trim())
        .filter(Boolean);
      if (testDeviceIdentifiers?.length) {
        // TestFlight QA builds register only explicitly listed devices. Store
        // builds omit this environment variable and always request live ads.
        await mobileAds().setRequestConfiguration({ testDeviceIdentifiers });
      }
      await mobileAds().initialize();
      return true;
    } catch (error) {
      console.warn('[rewardedAds] initialization failed', error);
      return false;
    }
  })();

  return initialization;
}

/** Show one opt-in rewarded video. A fresh ad is loaded for every request. */
export async function showRewardedAd(placement: RewardedAdPlacement): Promise<RewardedAdResult> {
  if (!(await initializeAds())) return 'unavailable';

  try {
    const verification = await createRewardNonce(placement);
    if (!verification) return 'unavailable';
    const {
      AdEventType,
      RewardedAd,
      RewardedAdEventType,
      TestIds,
    } = await import('react-native-google-mobile-ads');

    const configuredId = Platform.select({
      ios: IOS_REWARDED_IDS[placement],
      android: placement === 'import'
        ? process.env.EXPO_PUBLIC_ADMOB_REWARDED_IMPORT_ANDROID_ID
        : process.env.EXPO_PUBLIC_ADMOB_REWARDED_TRIP_ANDROID_ID,
    });
    // Never create impressions against production units during local testing.
    const adUnitId = __DEV__ ? TestIds.REWARDED : (configuredId || TestIds.REWARDED);
    const ad = RewardedAd.createForAdRequest(adUnitId, {
      requestNonPersonalizedAdsOnly: true,
      serverSideVerificationOptions: {
        userId: verification.userId,
        customData: verification.nonce,
      },
    });

    return await new Promise<RewardedAdResult>((resolve) => {
      let settled = false;
      let earned = false;
      const subscriptions: Array<() => void> = [];
      const finish = (result: RewardedAdResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        subscriptions.forEach((unsubscribe) => unsubscribe());
        resolve(result);
      };
      // Limits loading only. Once the ad is on screen, CLOSED ends the wait.
      const timeout = setTimeout(() => finish('unavailable'), 25_000);

      subscriptions.push(
        ad.addAdEventListener(RewardedAdEventType.LOADED, () => {
          if (settled) return;
          clearTimeout(timeout);
          ad.show().catch((error) => {
            console.warn('[rewardedAds] show failed', error);
            finish('unavailable');
          });
        }),
        ad.addAdEventListener(RewardedAdEventType.EARNED_REWARD, () => {
          earned = true;
        }),
        ad.addAdEventListener(AdEventType.CLOSED, () => finish(earned ? 'earned' : 'closed')),
        ad.addAdEventListener(AdEventType.ERROR, (error) => {
          console.warn('[rewardedAds] load failed', error);
          finish('unavailable');
        }),
      );

      ad.load();
    });
  } catch (error) {
    console.warn('[rewardedAds] failed to show', error);
    return 'unavailable';
  }
}
