import { Ionicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Linking, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { PurchasesOffering } from 'react-native-purchases';

import { PLANS, type BillingCycle } from '../src/config';
import {
  findPackage,
  getCurrentOffering,
  purchasePackage,
  restorePurchases,
} from '../src/lib/purchases';
import { colors } from '../src/theme/colors';

// ── Plan data ────────────────────────────────────────────────────────────────

type Tier = 'premium' | 'premium_plus';
type Period = BillingCycle;

const OPTION_DEFS: { tier: Tier; period: Period }[] = [
  { tier: 'premium', period: 'monthly' },
  { tier: 'premium', period: 'annual' },
  { tier: 'premium_plus', period: 'monthly' },
  { tier: 'premium_plus', period: 'annual' },
];

// Fallback display price (from config) used when RevenueCat offerings are
// unavailable (no key configured / offline / StoreKit not ready).
function formatCurrency(amount: number, currency: string, locale: string): string {
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency,
      minimumFractionDigits: currency === 'JPY' ? 0 : 2,
      maximumFractionDigits: currency === 'JPY' ? 0 : 2,
    }).format(amount);
  } catch {
    return currency === 'JPY' ? `¥${Math.round(amount).toLocaleString()}` : `${currency} ${amount.toFixed(2)}`;
  }
}

function fallbackPrice(tier: Tier, period: Period, locale: string): string {
  return formatCurrency(PLANS[tier].pricing[period], 'JPY', locale);
}

// ── Component ────────────────────────────────────────────────────────────────

export default function Paywall() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t, i18n } = useTranslation();
  const params = useLocalSearchParams<{ from?: string; tier?: string }>();

  const [tier, setTier] = useState<Tier>(params.tier === 'premium' ? 'premium' : 'premium_plus');
  const [period, setPeriod] = useState<Period>('annual');

  const [offering, setOffering] = useState<PurchasesOffering | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    getCurrentOffering().then((o) => {
      if (alive) setOffering(o);
    });
    return () => {
      alive = false;
    };
  }, []);

  // Resolve display price for a tier/period from the live offering, falling
  // back to config when the store price is unavailable.
  const priceFor = (tr: Tier, pr: Period): string => {
    const pkg = findPackage(offering, tr, pr);
    return pkg?.product.priceString ?? fallbackPrice(tr, pr, i18n.language);
  };

  const perDayFor = (tr: Tier, pr: Period): string => {
    const pkg = findPackage(offering, tr, pr);
    const price = pkg?.product.price ?? PLANS[tr].pricing[pr];
    const currency = pkg?.product.currencyCode ?? 'JPY';
    return formatCurrency(price / (pr === 'annual' ? 365 : 30), currency, i18n.language);
  };

  const annualSavingsFor = (tr: Tier): number => {
    const monthly = findPackage(offering, tr, 'monthly')?.product;
    const annual = findPackage(offering, tr, 'annual')?.product;
    const sameLiveCurrency = monthly && annual && monthly.currencyCode === annual.currencyCode;
    const monthlyPrice = sameLiveCurrency ? monthly.price : PLANS[tr].pricing.monthly;
    const annualPrice = sameLiveCurrency ? annual.price : PLANS[tr].pricing.annual;
    return Math.max(0, Math.round((1 - annualPrice / (monthlyPrice * 12)) * 100));
  };

  const selectedPrice = priceFor(tier, period);
  const periodLabel = period === 'annual' ? t('paywall.annual') : t('paywall.monthly');

  const dismiss = () => {
    // Preserve the screen that presented the paywall. Replacing the paywall
    // with `/(tabs)` used to present a second home/map screen as a modal, which
    // looked like the map was sliding up after closing from Profile.
    if (params.from === 'profile') {
      if (router.canGoBack()) {
        router.back();
      } else {
        // A restored/deep-linked paywall may not have a native back entry, but
        // it must still return to Profile rather than unexpectedly showing Map.
        router.replace('/profile');
      }
      return;
    }

    if (params.from !== 'onboarding' && router.canGoBack()) {
      router.back();
      return;
    }

    // Deep links and onboarding do not have a screen to reveal underneath.
    router.replace('/(tabs)');
  };

  const onPurchase = async () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    const pkg = findPackage(offering, tier, period);
    if (!pkg) {
      // Offerings not loaded (no key / not yet available). Fail visibly rather
      // than silently dismissing.
      setError(t('paywall.purchaseError'));
      return;
    }
    setBusy(true);
    const res = await purchasePackage(pkg);
    setBusy(false);
    if (res.ok) {
      dismiss();
    } else if (!res.cancelled) {
      setError(t('paywall.purchaseError'));
    }
  };

  const onRestore = async () => {
    if (busy) return;
    setError(null);
    setNotice(null);
    setBusy(true);
    const res = await restorePurchases();
    setBusy(false);
    if (res.ok && res.plan !== 'free') {
      setNotice(t('paywall.restored'));
      setTimeout(dismiss, 900);
    } else {
      setError(t('paywall.restoreEmpty'));
    }
  };

  return (
    <View className="flex-1 bg-base">
      <View
        className="flex-1"
        style={{
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
        }}
      >
        {/* Top bar */}
        <View className="flex-row items-center justify-between px-5 pt-2">
          <Pressable hitSlop={12} onPress={dismiss} disabled={busy}>
            <Text className="text-[16px] text-subtle">{t('paywall.close')}</Text>
          </Pressable>
          <Text className="text-[17px] font-bold text-ink">{tier === 'premium_plus' ? 'Premium+' : 'Premium'}</Text>
          <View style={{ width: 40 }} />
        </View>

        <ScrollView showsVerticalScrollIndicator={false} className="flex-1" contentContainerStyle={{ paddingBottom: 20 }}>
          {/* Hero */}
          <View className="items-center px-6 pt-5">
            <Text className="text-[26px] font-extrabold text-ink">{t('paywall.title')}</Text>
            <Text className="mt-2 text-center text-[15px] text-subtle">{t('paywall.subtitle')}</Text>
          </View>

          {/* Tier segment */}
          <View className="mx-5 mt-5 flex-row rounded-xl2 bg-card p-1" style={{ borderRadius: 14, borderWidth: 1, borderColor: colors.hairline }}>
            {(['premium', 'premium_plus'] as const).map((seg) => {
              const active = tier === seg;
              return (
                <Pressable
                  key={seg}
                  onPress={() => setTier(seg)}
                  className="flex-1 items-center rounded-xl py-2.5"
                  style={{
                    borderRadius: 12,
                    backgroundColor: active ? colors.ink : 'transparent',
                  }}
                >
                  <View className="flex-row items-center">
                    <Text className={`text-[15px] font-bold ${active ? 'text-white' : 'text-subtle'}`}>
                      {seg === 'premium' ? 'Premium' : 'Premium+'}
                    </Text>
                    {seg === 'premium_plus' && (
                      <MaterialCommunityIcons name="crown" size={14} color={active ? '#F59E0B' : colors.hairline} style={{ marginLeft: 4 }} />
                    )}
                  </View>
                </Pressable>
              );
            })}
          </View>

          {/* Period cards */}
          <View className="mx-5 mt-4" style={{ gap: 10 }}>
            {OPTION_DEFS.filter((o) => o.tier === tier).map((opt) => {
              const active = opt.period === period;
              return (
                <Pressable
                  key={opt.period}
                  onPress={() => setPeriod(opt.period)}
                  className="flex-row items-center rounded-xl2 px-4 py-3.5"
                  style={{
                    borderRadius: 16,
                    borderWidth: active ? 2 : 1,
                    borderColor: active ? colors.primary : colors.hairline,
                    backgroundColor: active ? '#FFF' : colors.card,
                  }}
                >
                  {tier === 'premium_plus' && opt.period === 'annual' && (
                    <View
                      style={{
                        position: 'absolute',
                        right: 18,
                        top: -12,
                        zIndex: 2,
                        borderRadius: 10,
                        paddingHorizontal: 9,
                        paddingVertical: 3,
                        backgroundColor: colors.primary,
                      }}
                    >
                      <Text style={{ fontSize: 10, fontWeight: '800', color: colors.white }}>{t('paywall.recommended')}</Text>
                    </View>
                  )}
                  <Ionicons
                    name={active ? 'radio-button-on' : 'radio-button-off'}
                    size={22}
                    color={active ? colors.primary : colors.hairline}
                  />
                  <View className="ml-3 flex-1">
                    <View className="flex-row items-center">
                      <Text className="text-[16px] font-semibold text-ink">
                        {opt.period === 'annual' ? t('paywall.annual') : t('paywall.monthly')}
                      </Text>
                      {opt.period === 'annual' && (
                        <View className="ml-2 rounded-full bg-primary px-2.5 py-0.5">
                          <Text className="text-[10px] font-bold text-white">
                            {t('paywall.saveBadge', { percent: annualSavingsFor(opt.tier) })}
                          </Text>
                        </View>
                      )}
                    </View>
                    <Text className="mt-0.5 text-[13px] text-subtle">
                      {t('paywall.perDay', { amount: perDayFor(opt.tier, opt.period) })}
                    </Text>
                  </View>
                  <Text className="text-[20px] font-extrabold text-ink">{priceFor(opt.tier, opt.period)}</Text>
                </Pressable>
              );
            })}
          </View>

          {/* Large outcome cards: real travel paywalls lead with the value the
              user gets, instead of asking them to calculate across a table. */}
          <View className="mx-5 mt-5">
            <Text className="mb-2 text-[13px] font-bold text-subtle">
              {t(tier === 'premium' ? 'paywall.stats.monthlyAllowance' : 'paywall.stats.usageLimit')}
            </Text>
            <View className="flex-row" style={{ gap: 10 }}>
              {(['places', 'trips'] as const).map((kind) => (
                <View
                  key={kind}
                  className="flex-1 items-center rounded-xl2 px-3 py-4"
                  style={{ borderRadius: 16, backgroundColor: colors.primarySoft }}
                >
                  <Text className="text-[27px] font-extrabold text-primary">
                    {t(`paywall.stats.${tier}.${kind}`)}
                  </Text>
                  <Text className="mt-1 text-[13px] font-semibold text-ink">
                    {t(`paywall.stats.${kind}Label`)}
                  </Text>
                </View>
              ))}
            </View>
            <View className="mt-3 rounded-xl2 bg-card px-4 py-3" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
              <View className="flex-row items-center">
                <Ionicons name="sparkles-outline" size={19} color={colors.primary} />
                <Text className="ml-2.5 text-[15px] text-ink">
                  {t(tier === 'premium' ? 'paywall.stats.premiumAi' : 'paywall.stats.plusAi')}
                </Text>
              </View>
              <View className="mt-2.5 flex-row items-center">
                <Ionicons name="videocam-off-outline" size={19} color={colors.primary} />
                <Text className="ml-2.5 text-[15px] text-ink">{t('paywall.stats.noAds')}</Text>
              </View>
            </View>
          </View>

          {/* Restore + Legal */}
          <Pressable className="mt-4 items-center py-2" onPress={onRestore} disabled={busy}>
            <Text className="text-[14px] text-subtle">{t('paywall.restore')}</Text>
          </Pressable>
          <Text className="mt-1 px-8 text-center text-[12px] leading-4 text-subtle">
            {t('paywall.legal')}
          </Text>
          <View className="mt-2 flex-row items-center justify-center" style={{ gap: 16 }}>
            <Pressable onPress={() => Linking.openURL('https://legal-six-sigma.vercel.app/terms')}>
              <Text className="text-[12px] text-primary">{t('paywall.terms')}</Text>
            </Pressable>
            <Pressable onPress={() => Linking.openURL('https://legal-six-sigma.vercel.app/privacy')}>
              <Text className="text-[12px] text-primary">{t('paywall.privacy')}</Text>
            </Pressable>
          </View>
        </ScrollView>

        {/* CTA */}
        <View className="px-5 pb-4 pt-2" style={{ borderTopWidth: 1, borderTopColor: colors.hairline }}>
          {error && (
            <Text className="mb-2 text-center text-[13px]" style={{ color: '#DC2626' }}>{error}</Text>
          )}
          {notice && (
            <Text className="mb-2 text-center text-[13px] text-primary">{notice}</Text>
          )}
          <Pressable
            onPress={onPurchase}
            disabled={busy}
            className="h-[56px] w-full flex-row items-center justify-center bg-primary"
            style={{ borderRadius: 999, opacity: busy ? 0.6 : 1 }}
          >
            {busy ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <Text className="text-[17px] font-bold text-white">
                {tier === 'premium' ? t('paywall.startPremium') : t('paywall.startPlus')}
                {'  '}
                {t('paywall.priceSuffix', { price: selectedPrice, period: periodLabel })}
              </Text>
            )}
          </Pressable>
          <Text className="mt-3 text-center text-[13px] text-subtle">{t('paywall.footer')}</Text>
        </View>
      </View>
    </View>
  );
}
