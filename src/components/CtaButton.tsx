import { Pressable, Text, View } from 'react-native';

type Variant = 'primary' | 'dark' | 'disabled';

type Props = {
  label: string;
  onPress?: () => void;
  variant?: Variant;
};

// 3-state CTA matching the trace: grey (disabled) -> black (active) -> blue (main)
export function CtaButton({ label, onPress, variant = 'primary' }: Props) {
  const disabled = variant === 'disabled';
  const bg =
    variant === 'primary'
      ? 'bg-primary'
      : variant === 'dark'
        ? 'bg-ink'
        : 'bg-hairline';
  const text = disabled ? 'text-subtle' : 'text-white';

  return (
    <Pressable
      onPress={disabled ? undefined : onPress}
      className={`h-[56px] w-full items-center justify-center rounded-xl2 ${bg}`}
      style={{ borderRadius: 24 }}
    >
      <View>
        <Text className={`text-[17px] font-semibold ${text}`}>{label}</Text>
      </View>
    </Pressable>
  );
}
