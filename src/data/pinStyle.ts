// Two-tier map pin system.
// Tier 1 = color bucket (food / city / nature) — the rough class at a glance.
// Tier 2 = one white line icon per category, so same-color pins still read
// apart. Icons are the magenta chroma-key line set in assets/pins.
import type { ImageSourcePropType } from 'react-native';

import type { Category } from './spots';

export type PinBucket = 'food' | 'city' | 'nature';

export const BUCKET_COLOR: Record<PinBucket, string> = {
  food: '#BC4F38', // brand red — eat & drink
  city: '#3E73B8', // muted blue — see, shop, stay, play, area
  nature: '#4E8C5A', // sage green — nature & wellness
};

const ICONS = {
  coffee: require('../../assets/pins/coffee.png'),
  restaurant: require('../../assets/pins/restaurant.png'),
  bar: require('../../assets/pins/bar.png'),
  photo: require('../../assets/pins/photo.png'),
  shopping: require('../../assets/pins/shopping.png'),
  hotel: require('../../assets/pins/hotel.png'),
  tree: require('../../assets/pins/tree.png'),
  wellness: require('../../assets/pins/wellness.png'),
  torii: require('../../assets/pins/torii.png'),
  ferris: require('../../assets/pins/ferris.png'),
} as const;

// Neutral grey for uncategorized spots — no icon, just a plain marker.
const OTHER_COLOR = '#8E8E93';

// Pre-composed pin images (color circle + icon + arrow, single PNG).
// Used with Marker's `image` prop for instant rendering (no View→bitmap).
const COMPOSED: Record<Category, ImageSourcePropType> = {
  Cafe: require('../../assets/pins/composed/pin_cafe.png'),
  Food: require('../../assets/pins/composed/pin_food.png'),
  Bar: require('../../assets/pins/composed/pin_bar.png'),
  Sight: require('../../assets/pins/composed/pin_sight.png'),
  Temple: require('../../assets/pins/composed/pin_temple.png'),
  Nature: require('../../assets/pins/composed/pin_nature.png'),
  Shop: require('../../assets/pins/composed/pin_shop.png'),
  Wellness: require('../../assets/pins/composed/pin_wellness.png'),
  Lodging: require('../../assets/pins/composed/pin_lodging.png'),
  Play: require('../../assets/pins/composed/pin_play.png'),
  Area: require('../../assets/pins/composed/pin_area.png'),
  Other: require('../../assets/pins/composed/pin_other.png'),
};

// Category → color bucket + line icon. `icon: null` = no dedicated icon yet
// (renders a plain white dot). TODO: Temple (鳥居) and Play (遊園地) icons still
// need to be drawn in the magenta chroma-key line style to match the set.
const STYLE: Record<Category, { bucket: PinBucket; icon: ImageSourcePropType | null }> = {
  Cafe: { bucket: 'food', icon: ICONS.coffee },
  Food: { bucket: 'food', icon: ICONS.restaurant },
  Bar: { bucket: 'food', icon: ICONS.bar },
  Sight: { bucket: 'city', icon: ICONS.photo },
  Temple: { bucket: 'city', icon: ICONS.torii },
  Nature: { bucket: 'nature', icon: ICONS.tree },
  Shop: { bucket: 'city', icon: ICONS.shopping },
  Wellness: { bucket: 'nature', icon: ICONS.wellness },
  Lodging: { bucket: 'city', icon: ICONS.hotel },
  Play: { bucket: 'city', icon: ICONS.ferris },
  Area: { bucket: 'city', icon: null },
  Other: { bucket: 'city', icon: null },
};

export function pinFor(category: Category): { color: string; icon: ImageSourcePropType | null } {
  if (category === 'Other') return { color: OTHER_COLOR, icon: null };
  const s = STYLE[category];
  return { color: BUCKET_COLOR[s.bucket], icon: s.icon };
}

/** Pre-composed pin image for use with Marker's `image` prop (fast). */
export function composedPin(category: Category): number {
  return COMPOSED[category] as number;
}
