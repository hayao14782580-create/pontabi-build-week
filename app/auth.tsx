import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Image, Platform, Pressable, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { Wordmark } from '../src/components/Wordmark';
import { useAuth } from '../src/store/AuthStore';
import { colors } from '../src/theme/colors';

type Card = {
  src: ReturnType<typeof require>;
  city: string;
  country: string;
  top: number;
  left: number;
  w: number;
  h: number;
  rotate: number;
};

const CARDS: Card[] = [
  { src: require('../assets/cities/paris.png'), city: 'Paris', country: 'France', top: 8, left: -18, w: 150, h: 178, rotate: -8 },
  { src: require('../assets/cities/rome.png'), city: 'Rome', country: 'Italy', top: -6, left: 150, w: 150, h: 168, rotate: 7 },
  { src: require('../assets/cities/bangkok.png'), city: 'Bangkok', country: 'Thailand', top: 150, left: 268, w: 150, h: 184, rotate: 10 },
  { src: require('../assets/cities/tokyo.png'), city: 'Tokyo', country: 'Japan', top: 168, left: -34, w: 152, h: 176, rotate: 8 },
  { src: require('../assets/cities/newyork.png'), city: 'New York', country: 'USA', top: 150, left: 108, w: 176, h: 196, rotate: -3 },
];

function CityCard({ card }: { card: Card }) {
  return (
    <View
      className="absolute overflow-hidden bg-card"
      style={{
        top: card.top,
        left: card.left,
        width: card.w,
        height: card.h,
        borderRadius: 22,
        transform: [{ rotate: `${card.rotate}deg` }],
        shadowColor: '#000',
        shadowOpacity: 0.22,
        shadowRadius: 14,
        shadowOffset: { width: 0, height: 8 },
      }}
    >
      <Image source={card.src} style={{ width: '100%', height: '100%' }} resizeMode="cover" />
      <LinearGradient
        colors={['transparent', 'rgba(0,0,0,0.55)']}
        style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 80, justifyContent: 'flex-end', padding: 12 }}
      >
        <Text className="text-[17px] font-bold text-white">{card.city}</Text>
        <Text className="text-[12px] text-white/80">{card.country}</Text>
      </LinearGradient>
    </View>
  );
}

// Google sign-in needs a web client id to exchange the ID token with Supabase.
// Without it the button would fail at runtime, so we disable it up front.
const GOOGLE_ENABLED = !!process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;

export default function Auth() {
  const router = useRouter();
  const { t } = useTranslation();
  const { signInWithApple, signInWithGoogle } = useAuth();
  const [busy, setBusy] = useState<null | 'apple' | 'google'>(null);

  // Run a provider sign-in: promote the anonymous session, and only navigate on
  // success. Errors surface as an alert; the user stays on this screen.
  const runSignIn = async (
    provider: 'apple' | 'google',
    signIn: () => Promise<void>,
  ) => {
    if (busy) return;
    setBusy(provider);
    try {
      await signIn();
      router.replace('/quests');
    } catch (e) {
      // A user-cancelled Apple/Google prompt shouldn't look like a failure.
      const msg = e instanceof Error ? e.message : String(e);
      if (!/cancel/i.test(msg)) {
        Alert.alert(t('auth.errorTitle'), t('auth.errorBody'));
      }
    } finally {
      setBusy(null);
    }
  };

  const handleApple = () => runSignIn('apple', signInWithApple);
  const handleGoogle = () => runSignIn('google', signInWithGoogle);

  return (
    <View className="flex-1">
      <LinearGradient
        colors={['#EAF4FF', colors.skyMid, colors.skyTop]}
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
      />
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View style={{ flex: 1 }}>
          <View style={{ height: 380, marginTop: 8 }}>
            {CARDS.map((c) => (
              <CityCard key={c.city} card={c} />
            ))}
          </View>
        </View>

        <View className="items-center px-6 pb-4">
          <Wordmark size={40} color="#FFFFFF" />
          <Text className="mt-3 text-center text-[16px] font-medium text-white/90">{t('auth.title')}</Text>

          {Platform.OS === 'ios' && (
            <Pressable
              onPress={handleApple}
              disabled={!!busy}
              accessibilityRole="button"
              accessibilityLabel={t('auth.apple')}
              hitSlop={8}
              className="mt-6 h-[56px] w-full flex-row items-center justify-center bg-white"
              style={{ borderRadius: 999, opacity: busy ? 0.7 : 1 }}
            >
              {busy === 'apple' ? (
                <ActivityIndicator size="small" color={colors.ink} />
              ) : (
                <>
                  <Ionicons name="logo-apple" size={20} color={colors.ink} />
                  <Text className="ml-2 text-[17px] font-semibold text-ink">{t('auth.apple')}</Text>
                </>
              )}
            </Pressable>
          )}

          <Pressable
            onPress={handleGoogle}
            disabled={!GOOGLE_ENABLED || !!busy}
            accessibilityRole="button"
            accessibilityLabel={t('auth.google')}
            accessibilityState={{ disabled: !GOOGLE_ENABLED }}
            hitSlop={8}
            className="mt-3 h-[56px] w-full flex-row items-center justify-center bg-white"
            style={{ borderRadius: 999, opacity: !GOOGLE_ENABLED || busy ? 0.5 : 1 }}
          >
            {busy === 'google' ? (
              <ActivityIndicator size="small" color="#EA4335" />
            ) : (
              <>
                <Ionicons name="logo-google" size={20} color="#EA4335" />
                <Text className="ml-2 text-[17px] font-semibold text-ink">{t('auth.google')}</Text>
              </>
            )}
          </Pressable>

          {!GOOGLE_ENABLED && (
            <Text className="mt-2 text-center text-[12px] leading-4 text-white/70">{t('auth.googleUnavailable')}</Text>
          )}

          <Text className="mt-4 text-center text-[12px] leading-5 text-white/80">{t('auth.terms')}</Text>
        </View>
      </SafeAreaView>
    </View>
  );
}
