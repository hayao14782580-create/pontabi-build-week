import { Ionicons } from '@expo/vector-icons';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { colors } from '../theme/colors';
import { ProgressBar } from './ProgressBar';

type Props = {
  progress: number;
  onBack?: () => void;
  onSkip?: () => void;
};

// Fixed nav row: back chevron / progress pill / Skip
export function NavRow({ progress, onBack, onSkip }: Props) {
  const { t } = useTranslation();
  return (
    <View className="h-11 flex-row items-center gap-3 px-1">
      <Pressable hitSlop={12} onPress={onBack} className="h-8 w-8 items-center justify-center">
        <Ionicons name="chevron-back" size={24} color={colors.ink} />
      </Pressable>
      <ProgressBar progress={progress} />
      {onSkip ? (
        <Pressable hitSlop={12} onPress={onSkip} className="h-8 items-center justify-center px-1">
          <Text className="text-[15px] font-medium text-subtle">{t('common.skip')}</Text>
        </Pressable>
      ) : (
        <View className="h-8 w-8" />
      )}
    </View>
  );
}
