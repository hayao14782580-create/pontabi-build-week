import { Text, View } from 'react-native';

import type { Category } from '../data/spots';
import { AuthenticatedImage } from './AuthenticatedImage';

// Category-tinted backgrounds for the emoji fallback thumbnail (shown only
// when a spot has no photo).
const TINT: Record<Category, string> = {
  Cafe: '#F3E9DD',
  Food: '#FCE7DA',
  Bar: '#F6E2CF',
  Sight: '#DDEBFF',
  Temple: '#E5E9F5',
  Nature: '#DFF3E4',
  Shop: '#E7E0FB',
  Wellness: '#FDE2E0',
  Lodging: '#E2E8F0',
  Play: '#FCE3F0',
  Area: '#EAF0F6',
  Other: '#EEF2F7',
};

type Props = {
  emoji: string;
  category: Category;
  size?: number;
  radius?: number;
  photoUrl?: string;
};

export function SpotThumb({ emoji, category, size = 48, radius = 12, photoUrl }: Props) {
  const fallback = (
    <View
      style={{ width: size, height: size, borderRadius: radius, backgroundColor: TINT[category] }}
      className="items-center justify-center"
    >
      <Text style={{ fontSize: size * 0.46 }}>{emoji}</Text>
    </View>
  );

  return (
    <AuthenticatedImage
      uri={photoUrl}
      style={{ width: size, height: size, borderRadius: radius }}
      fallback={fallback}
    />
  );
}
