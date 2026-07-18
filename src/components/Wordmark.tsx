import { Text } from 'react-native';

import { colors, fonts } from '../theme/colors';

type Props = {
  size?: number;
  color?: string;
};

// Editorial serif wordmark with wide tracking, matching the v2 mockup.
export function Wordmark({ size = 28, color = colors.ink }: Props) {
  return (
    <Text
      style={{
        fontSize: size,
        lineHeight: size * 1.1,
        fontFamily: fonts.serifLatin,
        fontWeight: '400',
        letterSpacing: size * 0.12,
        color,
      }}
    >
      pontabi
    </Text>
  );
}
