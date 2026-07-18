import { useRouter } from 'expo-router';
import { useEffect, useRef } from 'react';

import { useApp } from '../src/store/AppStore';
import { useAuth } from '../src/store/AuthStore';

export default function Index() {
  const router = useRouter();
  const { ready: authReady } = useAuth();
  const { ready: appReady, hasOnboarded } = useApp();
  const didRedirect = useRef(false);

  useEffect(() => {
    // Wait until both the auth session (anonymous sign-in) and the persisted
    // app state have hydrated. Onboarding is now gated on `hasOnboarded`
    // (persisted) rather than session presence, since every user always has a
    // session after anonymous sign-in.
    if (!authReady || !appReady || didRedirect.current) return;
    didRedirect.current = true;
    if (hasOnboarded) {
      router.replace('/(tabs)');
    } else {
      router.replace('/onboarding');
    }
  }, [authReady, appReady, hasOnboarded]);

  return null;
}
