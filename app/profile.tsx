import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Linking, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from 'expo-router';

import { FREE_IMPORTS, type PlanId } from '../src/config';
import { useAuth, getAccessToken, ensureSession } from '../src/store/AuthStore';
import { useApp } from '../src/store/AppStore';
import { triggerReset } from '../src/store/appStoreBridge';
import { supabase } from '../src/lib/supabaseClient';
import { getActivePlan, remainingImports } from '../src/lib/usage';
import { colors } from '../src/theme/colors';

function Stat({ value, label }: { value: number; label: string }) {
  return (
    <View className="flex-1 items-center">
      <Text className="text-[22px] font-extrabold text-ink">{value}</Text>
      <Text className="mt-0.5 text-[13px] text-subtle">{label}</Text>
    </View>
  );
}

function SettingRow({ icon, label, value, onPress, destructive }: { icon: keyof typeof Ionicons.glyphMap; label: string; value?: string; onPress?: () => void; destructive?: boolean }) {
  return (
    <Pressable onPress={onPress} className="flex-row items-center py-3.5">
      <Ionicons name={icon} size={20} color={destructive ? '#DC2626' : colors.subtle} />
      <Text className={`ml-3 flex-1 text-[16px] ${destructive ? 'text-red-600' : 'text-ink'}`}>{label}</Text>
      {value ? <Text className="mr-1 text-[15px] text-subtle">{value}</Text> : null}
      {!destructive && <Ionicons name="chevron-forward" size={18} color={colors.hairline} />}
    </Pressable>
  );
}

export default function Profile() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const { savedSpotIds, trips, lists } = useApp();
  const { user, signInWithApple, signInWithGoogle, signOut } = useAuth();

  const [remaining, setRemaining] = useState<number>(FREE_IMPORTS);
  // Actual plan for the badge display (kept in sync by the purchase flow).
  const [plan, setPlan] = useState<PlanId>('free');

  useFocusEffect(useCallback(() => {
    let active = true;
    remainingImports().then((rem) => { if (active) setRemaining(rem); });
    getActivePlan().then((p) => { if (active) setPlan(p); });
    return () => { active = false; };
  }, []));

  const toggleLang = () => i18n.changeLanguage(i18n.language === 'ja' ? 'en' : 'ja');
  // The active language's own name ("日本語" / "English") lives in each locale
  // file so it always renders correctly (no manual i18n.language branching).
  const langLabel = t('profile.languageName');

  const closeProfile = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace('/(tabs)');
    }
  };

  // Guest sign-in from the profile CTA: surface failures instead of silently
  // swallowing them. A cancelled prompt isn't treated as an error.
  const runGuestSignIn = async (signIn: () => Promise<void>) => {
    try {
      await signIn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (!/cancel/i.test(msg)) {
        Alert.alert(t('auth.errorTitle'), t('auth.errorBody'));
      }
    }
  };

  const displayName = user?.user_metadata?.full_name
    ?? user?.user_metadata?.name
    ?? user?.email?.split('@')[0]
    ?? t('profile.guest');

  const displayEmail = user?.email ?? '';

  const handleSignOut = () => {
    Alert.alert(
      t('profile.signOut'),
      t('profile.signOutConfirm'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('profile.signOut'),
          style: 'destructive',
          onPress: async () => {
            await signOut();
            router.replace('/auth');
          },
        },
      ],
    );
  };

  const handleDeleteAccount = () => {
    Alert.alert(
      t('profile.deleteConfirmTitle'),
      t('profile.deleteConfirmBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: async () => {
            try {
              const token = await getAccessToken();
              const anon = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
              const url = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
              const res = await fetch(`${url}/functions/v1/delete-account`, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  apikey: anon,
                  Authorization: `Bearer ${token}`,
                },
              });
              if (!res.ok) throw new Error(await res.text());
              // Server deleted the user; clean up locally.
              triggerReset();
              await supabase.auth.signOut();
              await ensureSession();
              router.replace('/auth');
            } catch {
              Alert.alert(t('profile.deleteAccount'), t('profile.deleteFailed'));
            }
          },
        },
      ],
    );
  };

  return (
    <View className="flex-1 bg-base">
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View className="flex-row items-center justify-between px-5 pt-2">
          <Text className="text-[22px] font-extrabold text-ink">{t('profile.title')}</Text>
          <Pressable hitSlop={12} onPress={closeProfile} className="h-8 w-8 items-center justify-center">
            <Ionicons name="close" size={24} color={colors.subtle} />
          </Pressable>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} className="flex-1 px-5" contentContainerStyle={{ paddingBottom: 32 }}>
          {/* Avatar + name */}
          <View className="mt-4 items-center">
            <View className="h-20 w-20 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
              <Ionicons name={user ? 'person' : 'person-outline'} size={36} color={user ? colors.primary : colors.subtle} />
            </View>
            <Text className="mt-3 text-[20px] font-extrabold text-ink">{displayName}</Text>
            {displayEmail ? (
              <Text className="mt-0.5 text-[13px] text-subtle">{displayEmail}</Text>
            ) : null}
            <View
              className="mt-1 flex-row items-center rounded-full bg-card px-3 py-1"
              style={{ borderWidth: 1, borderColor: colors.hairline }}
            >
              <Text className="text-[13px] text-subtle">{t('profile.plan')}: </Text>
              <Text className="text-[13px] font-bold text-ink">
                {plan === 'free' ? t('profile.free') : plan === 'premium' ? t('profile.premium') : t('profile.premiumPlus')}
              </Text>
            </View>
          </View>

          {/* Login CTA for guests */}
          {!user && (
            <View className="mt-4 rounded-xl2 bg-card p-4" style={{ borderRadius: 18, borderWidth: 1, borderColor: colors.hairline }}>
              <Text className="text-center text-[15px] font-semibold text-ink">{t('profile.loginCta')}</Text>
              <Text className="mt-1 text-center text-[13px] text-subtle">{t('profile.loginSub')}</Text>
              {Platform.OS === 'ios' && (
                <Pressable
                  onPress={() => runGuestSignIn(signInWithApple)}
                  accessibilityRole="button"
                  accessibilityLabel={t('auth.apple')}
                  hitSlop={8}
                  className="mt-4 h-[48px] w-full flex-row items-center justify-center rounded-full bg-ink"
                >
                  <Ionicons name="logo-apple" size={18} color="#FFF" />
                  <Text className="ml-2 text-[16px] font-semibold text-white">{t('auth.apple')}</Text>
                </Pressable>
              )}
              <Pressable
                onPress={() => runGuestSignIn(signInWithGoogle)}
                accessibilityRole="button"
                accessibilityLabel={t('auth.google')}
                hitSlop={8}
                className="mt-2 h-[48px] w-full flex-row items-center justify-center rounded-full bg-card"
                style={{ borderWidth: 1, borderColor: colors.hairline }}
              >
                <Ionicons name="logo-google" size={18} color="#EA4335" />
                <Text className="ml-2 text-[16px] font-semibold text-ink">{t('auth.google')}</Text>
              </Pressable>
            </View>
          )}

          {/* Stats */}
          <View className="mt-5 flex-row rounded-xl2 bg-card py-4" style={{ borderRadius: 18, borderWidth: 1, borderColor: colors.hairline }}>
            <Stat value={savedSpotIds.length} label={t('profile.savedSpots')} />
            <View className="w-[1px] bg-hairline" />
            <Stat value={trips.length} label={t('profile.trips')} />
            <View className="w-[1px] bg-hairline" />
            <Stat value={lists.length} label={t('profile.lists')} />
          </View>

          {/* Imports + Upgrade CTA */}
          <Pressable
            onPress={() => remaining !== -1
              ? router.push({
                  pathname: '/paywall',
                  params: {
                    from: 'profile',
                    ...(plan === 'free' ? {} : { tier: 'premium_plus' }),
                  },
                })
              : undefined}
            className="mt-3 flex-row items-center rounded-xl2 bg-card p-4"
            style={{ borderRadius: 18, borderWidth: 1, borderColor: colors.hairline }}
          >
            <Ionicons name="sparkles" size={20} color={colors.primary} />
            <Text className="ml-3 flex-1 text-[16px] text-ink">{t('profile.imports')}</Text>
            <Text className="text-[18px] font-extrabold text-ink">{remaining === -1 ? '∞' : remaining}</Text>
            {remaining !== -1 && (
              <View className="ml-2 rounded-full bg-primary px-2.5 py-1">
                <Text className="text-[11px] font-bold text-white">{t('profile.upgrade')}</Text>
              </View>
            )}
          </Pressable>

          {/* Settings */}
          <Text className="mb-1 mt-6 text-[15px] font-bold text-subtle">{t('profile.settings')}</Text>
          <View className="rounded-xl2 bg-card px-4" style={{ borderRadius: 18, borderWidth: 1, borderColor: colors.hairline }}>
            <SettingRow icon="language-outline" label={t('profile.language')} value={langLabel} onPress={toggleLang} />
            <View className="h-[1px] bg-hairline" />
            <SettingRow icon="document-text-outline" label={t('profile.terms')} onPress={() => Linking.openURL('https://legal-six-sigma.vercel.app/terms')} />
            <View className="h-[1px] bg-hairline" />
            <SettingRow icon="shield-checkmark-outline" label={t('profile.privacy')} onPress={() => Linking.openURL('https://legal-six-sigma.vercel.app/privacy')} />
            {user && (
              <>
                <View className="h-[1px] bg-hairline" />
                <SettingRow
                  icon="log-out-outline"
                  label={t('profile.signOut')}
                  onPress={handleSignOut}
                  destructive
                />
              </>
            )}
            <View className="h-[1px] bg-hairline" />
            <SettingRow
              icon="trash-outline"
              label={t('profile.deleteAccount')}
              onPress={handleDeleteAccount}
              destructive
            />
          </View>
        </ScrollView>
      </SafeAreaView>
    </View>
  );
}
