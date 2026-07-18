import { Pressable, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

import { colors } from '../theme/colors';

type Props = {
  emoji?: string;
  label: string;
  selected: boolean;
  onPress: () => void;
};

// Radio card: left emoji / center text / right radio. Blue border + check when selected.
export function RadioCard({ emoji, label, selected, onPress }: Props) {
  return (
    <Pressable
      onPress={onPress}
      className={`mb-3 h-[60px] flex-row items-center rounded-xl2 border bg-card px-4 ${
        selected ? 'border-primary' : 'border-hairline'
      }`}
      style={{ borderRadius: 20, borderWidth: selected ? 2 : 1 }}
    >
      {emoji ? <Text className="mr-3 text-[22px]">{emoji}</Text> : null}
      <Text className="flex-1 text-[16px] font-medium text-ink">{label}</Text>
      {selected ? (
        <Ionicons name="checkmark-circle" size={24} color={colors.primary} />
      ) : (
        <View className="h-[22px] w-[22px] rounded-full border-2 border-hairline" />
      )}
    </Pressable>
  );
}
