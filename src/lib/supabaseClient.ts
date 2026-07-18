// Central Supabase client with auth session management.
// Uses expo-secure-store for token persistence when available,
// falls back to AsyncStorage if the native module isn't built yet.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import { Platform } from 'react-native';

const URL = process.env.EXPO_PUBLIC_SUPABASE_URL ?? '';
const ANON = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '';

// Try to use SecureStore, fall back to AsyncStorage if native module missing.
let SecureStore: typeof import('expo-secure-store') | null = null;
try {
  SecureStore = require('expo-secure-store');
} catch {
  // Native module not available — use AsyncStorage fallback
}

const AUTH_STORAGE_PREFIX = 'pontabi.auth.';

const storageAdapter = {
  getItem: async (key: string): Promise<string | null> => {
    if (Platform.OS === 'web') return null;
    if (SecureStore) {
      try {
        return await SecureStore.getItemAsync(AUTH_STORAGE_PREFIX + key);
      } catch {
        // SecureStore failed, fall through to AsyncStorage
      }
    }
    return AsyncStorage.getItem(AUTH_STORAGE_PREFIX + key);
  },
  setItem: async (key: string, value: string): Promise<void> => {
    if (Platform.OS === 'web') return;
    if (SecureStore) {
      try {
        await SecureStore.setItemAsync(AUTH_STORAGE_PREFIX + key, value);
        return;
      } catch {
        // fall through
      }
    }
    await AsyncStorage.setItem(AUTH_STORAGE_PREFIX + key, value);
  },
  removeItem: async (key: string): Promise<void> => {
    if (Platform.OS === 'web') return;
    if (SecureStore) {
      try {
        await SecureStore.deleteItemAsync(AUTH_STORAGE_PREFIX + key);
        return;
      } catch {
        // fall through
      }
    }
    await AsyncStorage.removeItem(AUTH_STORAGE_PREFIX + key);
  },
};

export const supabase = createClient(URL, ANON, {
  auth: {
    storage: storageAdapter,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
});
