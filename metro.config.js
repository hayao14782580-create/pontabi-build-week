const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const config = getDefaultConfig(__dirname);

// Block @maplibre when MAP_ENGINE is 'apple' (default).
// MapLibre requires a native binary not available in Expo Go.
const MAP_ENGINE = 'apple'; // keep in sync with src/config.ts
if (MAP_ENGINE !== 'maplibre') {
  const { mergeConfig } = require('metro-config');
  const path = require('path');
  const escaped = path
    .resolve(__dirname, 'node_modules', '@maplibre')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  config.resolver = config.resolver || {};
  // Use the same flags as the default blockList patterns
  const existing = config.resolver.blockList;
  if (existing instanceof RegExp) {
    // Combine into a single regex with | (preserving default flags)
    config.resolver.blockList = new RegExp(
      `${existing.source}|${escaped}`,
      existing.flags,
    );
  } else {
    config.resolver.blockList = new RegExp(escaped);
  }
}

module.exports = withNativeWind(config, { input: './global.css' });
