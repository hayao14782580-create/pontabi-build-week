import { View } from 'react-native';

type Props = { progress: number }; // 0..1

export function ProgressBar({ progress }: Props) {
  const pct = Math.max(0, Math.min(1, progress));
  return (
    <View className="h-[6px] flex-1 overflow-hidden rounded-pill bg-hairline">
      <View
        className="h-full rounded-pill bg-primary"
        style={{ width: `${pct * 100}%` }}
      />
    </View>
  );
}
