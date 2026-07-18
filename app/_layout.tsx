import '../global.css';
import '../src/i18n';

import * as Sentry from '@sentry/react-native';
import { ErrorBoundary, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { ShareProgressOverlay } from '../src/components/ShareProgressOverlay';
import { initPurchases } from '../src/lib/purchases';
import { AuthProvider, useAuth } from '../src/store/AuthStore';
import { AppProvider } from '../src/store/AppStore';

Sentry.init({
  dsn: process.env.EXPO_PUBLIC_SENTRY_DSN,
  enabled: !!process.env.EXPO_PUBLIC_SENTRY_DSN,
  // Crash-only monitoring for now; set > 0 later to enable performance tracing
  tracesSampleRate: 0,
});

export { ErrorBoundary };

// Keep the tab navigator underneath modal/deep-linked screens. Without an
// initial route, a reload or direct link can create a one-screen stack and any
// `back()` action from that screen has nowhere to go.
export const unstable_settings = {
  initialRouteName: '(tabs)',
};

// Configure RevenueCat once the auth session is ready, using the Supabase
// auth.uid as the RevenueCat appUserID so purchases stay attributed across
// sign-in and reinstall. No-op when no RevenueCat key is configured.
function PurchasesBootstrap() {
  const { ready, user } = useAuth();
  useEffect(() => {
    if (ready) void initPurchases(user?.id ?? null);
  }, [ready, user?.id]);
  return null;
}

function RootLayout() {
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <AuthProvider>
          <PurchasesBootstrap />
          <AppProvider>
            <StatusBar style="dark" />
            <Stack
              screenOptions={{
                headerShown: false,
                contentStyle: { backgroundColor: '#FAF7F2' },
              }}
            >
              <Stack.Screen name="index" />
              <Stack.Screen name="onboarding" />
              <Stack.Screen name="paywall" options={{ presentation: 'fullScreenModal', gestureEnabled: false }} />
              <Stack.Screen name="auth" />
              <Stack.Screen name="quests" />
              <Stack.Screen name="(tabs)" />
              <Stack.Screen name="import" options={{ presentation: 'modal' }} />
              <Stack.Screen name="import-guide" options={{ presentation: 'modal' }} />
              <Stack.Screen name="spot/[id]" options={{ presentation: 'modal' }} />
              <Stack.Screen name="trip/[id]" />
              <Stack.Screen name="trip/new" options={{ presentation: 'fullScreenModal', gestureEnabled: false }} />
              <Stack.Screen name="list/[id]" />
              <Stack.Screen name="list/new" options={{ presentation: 'modal' }} />
              <Stack.Screen name="profile" options={{ presentation: 'modal' }} />
            </Stack>
            <ShareProgressOverlay />
          </AppProvider>
        </AuthProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default Sentry.wrap(RootLayout);
