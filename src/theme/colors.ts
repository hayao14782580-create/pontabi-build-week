// Pontabi design tokens — warm travel tone for the Japan launch.
// Kept in sync with tailwind.config.js so non-className contexts
// (map markers, status bar, gradients) can reuse the same values.
export const colors = {
  base: '#F4EFE7',
  ink: '#2A211B',
  subtle: '#9A8E82',
  primary: '#BC4F38',
  primaryDark: '#A23E2C',
  mapBlue: '#2E6BFF',
  coral: '#BC4F38',
  success: '#23C16B',
  warn: '#FFA53C',
  card: '#FAF6F0',
  hairline: '#E7DECF',
  white: '#FFFFFF',
  skyTop: '#E7C9B5',
  skyMid: '#EFDCCB',
  skyBottom: '#F4EFE7',
  primarySoft: '#F3E3D8',
} as const;

// Editorial serif tone for the v2 look. iOS system faces (no bundled font):
// Hiragino Mincho carries both kanji/kana and latin serif glyphs, so a single
// family keeps Japanese headings and the latin wordmark visually consistent.
export const fonts = {
  serif: 'Hiragino Mincho ProN',
  serifLatin: 'Georgia',
} as const;

export const radius = {
  md: 12,
  lg: 16,
  xl: 20,
  xl2: 24,
  pill: 999,
} as const;

export const spacing = {
  screenX: 20,
} as const;

export type ColorKey = keyof typeof colors;
