// Auth context: Apple/Google sign-in via Supabase Auth.
// Native modules are checked before loading to avoid crashes when the binary
// hasn't been rebuilt with the new native dependencies.

import type { Session, User } from '@supabase/supabase-js';
import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { AppState, NativeModules, Platform } from 'react-native';

import { supabase } from '../lib/supabaseClient';
import { triggerReset, triggerPostLoginSync } from './appStoreBridge';

// ── Types ────────────────────────────────────────────────────────────────────

type AuthState = {
  ready: boolean;
  session: Session | null;
  user: User | null;
  signInWithApple: () => Promise<void>;
  signInWithGoogle: () => Promise<void>;
  signOut: () => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

// ── Check native module availability without crashing ────────────────────────

const HAS_APPLE_AUTH = Platform.OS === 'ios' && !!NativeModules.ExpoAppleAuthentication;
const HAS_GOOGLE_SIGNIN = !!NativeModules.RNGoogleSignin;

// Configure Google Sign-In only if native module is available
if (HAS_GOOGLE_SIGNIN) {
  const { GoogleSignin } = require('@react-native-google-signin/google-signin');
  const webClientId = process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '';
  if (webClientId) {
    GoogleSignin.configure({ webClientId });
  }
}

// ── Anonymous session bootstrap ──────────────────────────────────────────────
// Every user gets a Supabase auth.uid so RLS (user_id = auth.uid()) works and
// saves are attributable. On first launch (or after sign-out) we create an
// anonymous session; Apple/Google sign-in later *promotes* it via linkIdentity,
// preserving the same uid (and thus all existing spot_saves rows).

let signInInFlight: Promise<Session | null> | null = null;

async function createAnonymousSession(): Promise<Session | null> {
  const { error } = await supabase.auth.signInAnonymously();
  if (error) throw error;
  const { data } = await supabase.auth.getSession();
  return data.session ?? null;
}

// Returns a live session, creating an anonymous one if none exists.
// Never throws: on failure (e.g. offline) it returns null and the caller falls
// back to the anon key / local-only operation. Concurrent callers share a
// single in-flight sign-in so we never fire duplicate anonymous sign-ups.
export async function ensureSession(): Promise<Session | null> {
  const { data } = await supabase.auth.getSession();
  if (data.session) return data.session;
  if (!signInInFlight) {
    signInInFlight = createAnonymousSession().finally(() => {
      signInInFlight = null;
    });
  }
  try {
    return await signInInFlight;
  } catch {
    // Offline or anonymous sign-ins disabled — the app keeps running locally
    // and this is retried on the next call and when the app returns to focus.
    return null;
  }
}

// Promote the current (anonymous) session to a permanent identity, keeping the
// same auth.uid so spot_saves created while anonymous stay attributed to the
// user. Requires "Manual linking" enabled in Supabase; if linking fails (e.g.
// the identity already belongs to another account, or linking is disabled) we
// fall back to a normal sign-in.
async function promoteWithIdToken(
  provider: 'apple' | 'google',
  token: string,
): Promise<void> {
  const { data } = await supabase.auth.getSession();
  const isAnon = data.session?.user?.is_anonymous ?? false;
  if (isAnon) {
    const { error } = await supabase.auth.linkIdentity({ provider, token });
    if (!error) return;
    console.warn(`[auth] linkIdentity(${provider}) failed, falling back to sign-in:`, error.message);
  }
  const { error } = await supabase.auth.signInWithIdToken({ provider, token });
  if (error) throw error;
}

// ── Provider ─────────────────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    // Restore an existing session or bootstrap an anonymous one.
    ensureSession().then((s) => {
      setSession(s);
      setReady(true);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
    });

    // Retry the anonymous sign-in when the app returns to the foreground, in
    // case the first attempt failed while offline.
    const appStateSub = AppState.addEventListener('change', (st) => {
      if (st === 'active') {
        ensureSession().then((s) => {
          if (s) setSession(s);
        });
      }
    });

    return () => {
      subscription.unsubscribe();
      appStateSub.remove();
    };
  }, []);

  const signInWithApple = async () => {
    if (!HAS_APPLE_AUTH) {
      throw new Error('Apple Sign-In not available. Rebuild the app with: npx expo run:ios');
    }

    const AppleAuth = require('expo-apple-authentication');

    const credential = await AppleAuth.signInAsync({
      requestedScopes: [
        AppleAuth.AppleAuthenticationScope.FULL_NAME,
        AppleAuth.AppleAuthenticationScope.EMAIL,
      ],
    });

    if (!credential.identityToken) {
      throw new Error('Apple sign-in: no identity token');
    }

    // Promote the anonymous session (keeps the same auth.uid).
    await promoteWithIdToken('apple', credential.identityToken);
    // Trigger cloud state sync (merge server backup with local state).
    triggerPostLoginSync();
  };

  const signInWithGoogle = async () => {
    if (!HAS_GOOGLE_SIGNIN) {
      throw new Error('Google Sign-In not available. Rebuild the app with: npx expo run:ios');
    }

    const { GoogleSignin } = require('@react-native-google-signin/google-signin');

    await GoogleSignin.hasPlayServices();
    const response = await GoogleSignin.signIn();

    if (!response.data?.idToken) {
      throw new Error('Google sign-in: no ID token');
    }

    // Promote the anonymous session (keeps the same auth.uid).
    await promoteWithIdToken('google', response.data.idToken);
    // Trigger cloud state sync (merge server backup with local state).
    triggerPostLoginSync();
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    // Clear user-scoped persisted state (savedSpotIds, bookmarked, notes, etc.)
    triggerReset();
    // Immediately re-establish an anonymous session so the app keeps a valid
    // auth.uid for saves/writes after the user signs out.
    const s = await ensureSession();
    setSession(s);
  };

  const value: AuthState = {
    ready,
    session,
    user: session?.user ?? null,
    signInWithApple,
    signInWithGoogle,
    signOut,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}

// Helper: get current access token for API calls. Always returns a session JWT
// when one can be established (bootstrapping an anonymous session if needed);
// only falls back to the anon key when the network is unavailable so read-only
// calls against public tables still work.
export async function getAccessToken(): Promise<string> {
  const session = await ensureSession();
  if (session?.access_token) return session.access_token;
  return process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';
}
