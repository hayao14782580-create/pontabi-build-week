import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { colors } from '../theme/colors';

type Props = {
  min?: number;
  max?: number;
  value: number;
  onChange: (v: number) => void;
};

// Stepper-style number picker. Replaced the momentum wheel: flicking 1→2
// routinely overshot to 3 and slow drags never fired the settle event —
// a plus/minus stepper is precise and needs no gesture tuning.
export function ScrollPicker({ min = 1, max = 7, value, onChange }: Props) {
  const dec = () => onChange(Math.max(min, value - 1));
  const inc = () => onChange(Math.min(max, value + 1));

  const Btn = ({ icon, onPress, disabled }: { icon: 'remove' | 'add'; onPress: () => void; disabled: boolean }) => (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={icon === 'add' ? '+' : '−'}
      style={{
        width: 52,
        height: 52,
        borderRadius: 26,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.card,
        borderWidth: 1,
        borderColor: colors.hairline,
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Ionicons name={icon} size={24} color={colors.ink} />
    </Pressable>
  );

  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 28, paddingVertical: 16 }}>
      <Btn icon="remove" onPress={dec} disabled={value <= min} />
      <Text
        style={{
          fontSize: 44,
          fontWeight: '700',
          color: colors.ink,
          minWidth: 72,
          textAlign: 'center',
          fontVariant: ['tabular-nums'],
        }}
      >
        {value}
      </Text>
      <Btn icon="add" onPress={inc} disabled={value >= max} />
    </View>
  );
}
