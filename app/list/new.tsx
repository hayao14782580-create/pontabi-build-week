import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useAppActions } from '../../src/store/AppStore';
import { colors } from '../../src/theme/colors';

const EMOJIS = ['📍', '☕️', '🍜', '🎨', '🌿', '📸', '🍣', '⛩️', '🌆', '♨️'];

export default function NewList() {
  const router = useRouter();
  const { t } = useTranslation();
  const { createList } = useAppActions();

  const [name, setName] = useState('');
  const [emoji, setEmoji] = useState(EMOJIS[0]);

  const canCreate = name.trim().length > 0;
  const submit = () => {
    if (!canCreate) return;
    const id = createList(name.trim(), emoji);
    router.replace(`/list/${id}`);
  };

  return (
    <View className="flex-1 bg-base">
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View className="flex-row items-center justify-between px-5 pt-2">
          <Text className="text-[22px] font-extrabold text-ink">{t('lists.newList')}</Text>
          <Pressable hitSlop={12} onPress={() => router.back()} className="h-8 w-8 items-center justify-center">
            <Ionicons name="close" size={24} color={colors.subtle} />
          </Pressable>
        </View>

        <View className="mt-5 px-5">
          <View className="rounded-xl2 bg-card px-4" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder={t('lists.namePlaceholder')}
              placeholderTextColor={colors.subtle}
              autoFocus
              className="h-[52px] text-[16px] text-ink"
            />
          </View>
        </View>

        <View className="mt-5 flex-row flex-wrap px-5" style={{ gap: 10 }}>
          {EMOJIS.map((e) => {
            const active = e === emoji;
            return (
              <Pressable
                key={e}
                onPress={() => setEmoji(e)}
                className="h-12 w-12 items-center justify-center rounded-full bg-card"
                style={{ borderWidth: active ? 2 : 1, borderColor: active ? colors.primary : colors.hairline }}
              >
                <Text className="text-[22px]">{e}</Text>
              </Pressable>
            );
          })}
        </View>

        <View className="flex-1" />

        <View className="px-5 pb-4">
          <Pressable
            disabled={!canCreate}
            onPress={submit}
            className="h-[54px] items-center justify-center rounded-xl2"
            style={{ borderRadius: 20, backgroundColor: canCreate ? colors.primary : colors.hairline }}
          >
            <Text className={`text-[17px] font-bold ${canCreate ? 'text-white' : 'text-subtle'}`}>{t('lists.create')}</Text>
          </Pressable>
        </View>
      </SafeAreaView>
    </View>
  );
}
