// When MAP_ENGINE !== 'maplibre', metro.config.js blocks this package entirely.
// The dynamic require + try/catch handles the case where the module is blocked
// or the native binary is absent (Expo Go).
let Camera: any, Map: any, Marker: any;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mlrn = require('@maplibre/maplibre-react-native');
  Camera = mlrn.Camera;
  Map = mlrn.Map;
  Marker = mlrn.Marker;
} catch {
  // Blocked or unavailable — MapLibreMap renders null.
}
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, View } from 'react-native';

import type { Spot } from '../data/spots';
import { colors } from '../theme/colors';
// Warm editorial (v2) map style: OpenFreeMap's positron recolored to the cream +
// terracotta palette, paled down, with faint roads and Japanese labels. Tiles /
// glyphs / sprites are still OpenFreeMap's hosted vector data ($0, no key) — only
// paint colors, fonts and label language are remapped.
import warmStyle from '../../assets/map/pontabi-warm.json';

// MapLibre uses GeoJSON [longitude, latitude] order (opposite of Apple Maps).
const TOKYO_CENTER: [number, number] = [139.745, 35.68];

// Label language follows the app locale. Same font / size / minzoom logic for
// both — only which name field we read changes, so visibility behaves identically.
const LABEL_FIELD: Record<string, unknown> = {
  ja: ['coalesce', ['get', 'name:ja'], ['get', 'name'], ['get', 'name:latin']],
  en: ['coalesce', ['get', 'name:en'], ['get', 'name:latin'], ['get', 'name']],
};

function styleForLang(lang: string) {
  const field = LABEL_FIELD[lang] ?? LABEL_FIELD.en;
  const style = structuredClone(warmStyle) as { layers: { layout?: Record<string, unknown> }[] };
  for (const layer of style.layers) {
    if (layer.layout && 'text-field' in layer.layout) {
      layer.layout['text-field'] = field;
    }
  }
  return style;
}

type Props = {
  spots: Spot[];
  onPressSpot: (id: string) => void;
};

export function MapLibreMap({ spots, onPressSpot }: Props) {
  const { i18n } = useTranslation();
  const lang = i18n.language?.startsWith('ja') ? 'ja' : 'en';
  const mapStyle = useMemo(() => styleForLang(lang), [lang]);

  // Native module not available (Expo Go) — render nothing
  if (!Map) return null;

  return (
    <Map style={{ flex: 1 }} mapStyle={mapStyle as never}>
      <Camera initialViewState={{ center: TOKYO_CENTER, zoom: 12 }} />
      {spots.map((spot) => (
        <Marker key={spot.id} lngLat={[spot.longitude, spot.latitude]} anchor="bottom">
          <Pressable onPress={() => onPressSpot(spot.id)} hitSlop={8}>
            <TeardropPin />
          </Pressable>
        </Marker>
      ))}
    </Map>
  );
}

// Plain terracotta teardrop, matching the v2 mockup pins (no emoji).
function TeardropPin() {
  return (
    <View style={{ alignItems: 'center' }}>
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 11,
          borderBottomRightRadius: 2,
          backgroundColor: colors.primary,
          transform: [{ rotate: '45deg' }],
          shadowColor: '#000',
          shadowOpacity: 0.25,
          shadowRadius: 3,
          shadowOffset: { width: 0, height: 2 },
        }}
      >
        <View
          style={{
            position: 'absolute',
            top: 6,
            left: 6,
            width: 8,
            height: 8,
            borderRadius: 4,
            backgroundColor: 'rgba(255,255,255,0.55)',
            transform: [{ rotate: '-45deg' }],
          }}
        />
      </View>
    </View>
  );
}
