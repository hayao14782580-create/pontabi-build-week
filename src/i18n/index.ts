import AsyncStorage from '@react-native-async-storage/async-storage';
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { getLocales } from 'expo-localization';

import en from './locales/en.json';
import ja from './locales/ja.json';

const LANG_KEY = 'pontabi.language';

// English is primary / fallback; Japanese runs in parallel.
const deviceLang = getLocales()[0]?.languageCode ?? 'en';

i18n.use(initReactI18next).init({
  resources: {
    en: { translation: en },
    ja: { translation: ja },
  },
  lng: deviceLang === 'ja' ? 'ja' : 'en',
  fallbackLng: 'en',
  interpolation: { escapeValue: false },
});

// Restore the user's explicit in-app language choice (overrides device locale).
// Without this, changeLanguage() is lost on every restart and spot names fall
// back to the device language.
AsyncStorage.getItem(LANG_KEY).then((saved) => {
  if (saved && saved !== i18n.language) void i18n.changeLanguage(saved);
});

// Persist every explicit language change.
i18n.on('languageChanged', (lng) => {
  void AsyncStorage.setItem(LANG_KEY, lng);
});

export default i18n;
