import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { SpotThumb } from '../../src/components/SpotThumb';
import { spotDisplayArea, spotDisplayName, type Spot } from '../../src/data/spots';
import { useApp } from '../../src/store/AppStore';
import { colors } from '../../src/theme/colors';

export default function ListDetail() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { lists, removeSpotFromList, addSpotToList, deleteList, getSpot } = useApp();
  const [showAdd, setShowAdd] = useState(false);

  const list = lists.find((l) => l.id === id);
  if (!list) {
    return (
      <View className="flex-1 bg-base">
        <SafeAreaView className="flex-1 items-center justify-center" edges={['top', 'bottom']}>
          <Text className="text-[16px] text-subtle">{t('lists.notFound')}</Text>
          <Pressable onPress={() => router.back()} className="mt-4 h-10 items-center justify-center rounded-full bg-card px-5" style={{ borderWidth: 1, borderColor: colors.hairline }}>
            <Ionicons name="chevron-back" size={18} color={colors.ink} />
          </Pressable>
        </SafeAreaView>
      </View>
    );
  }

  const spots = list.spotIds.map((sid) => getSpot(sid)).filter((s): s is NonNullable<typeof s> => !!s);

  const onDelete = () => {
    Alert.alert(
      t('lists.deleteList'),
      t('lists.deleteConfirm'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('common.delete'),
          style: 'destructive',
          onPress: () => {
            deleteList(list.id);
            router.back();
          },
        },
      ],
    );
  };

  return (
    <View className="flex-1 bg-base">
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View className="flex-row items-center justify-between px-5 pt-2">
          <Pressable hitSlop={12} onPress={() => router.back()} accessibilityLabel={t('common.back')} accessibilityRole="button" className="h-9 w-9 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
            <Ionicons name="chevron-back" size={22} color={colors.ink} />
          </Pressable>
          <Pressable hitSlop={12} onPress={onDelete} accessibilityLabel={t('lists.deleteList')} accessibilityRole="button" className="h-9 w-9 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
            <Ionicons name="trash-outline" size={18} color={colors.subtle} />
          </Pressable>
        </View>

        <View className="flex-row items-center px-5 pt-3">
          <View className="h-14 w-14 items-center justify-center rounded-xl2 bg-card" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
            <Text className="text-[28px]">{list.emoji}</Text>
          </View>
          <View className="ml-3 flex-1">
            <Text className="text-[24px] font-extrabold text-ink">{list.name}</Text>
            <Text className="mt-0.5 text-[14px] text-subtle">{t('lists.spotsCount', { count: spots.length })}</Text>
          </View>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} className="mt-4 flex-1 px-5" contentContainerStyle={{ paddingBottom: 80 }}>
          {spots.length === 0 ? (
            <Text className="mt-10 text-center text-[15px] text-subtle">{t('lists.empty')}</Text>
          ) : (
            spots.map((spot) => (
              <View
                key={spot.id}
                className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
                style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
              >
                <Pressable className="flex-1 flex-row items-center" onPress={() => router.push(`/spot/${spot.id}`)}>
                  <SpotThumb emoji={spot.emoji} category={spot.category} size={48} radius={12} photoUrl={spot.photoUrl} />
                  <View className="ml-3 flex-1">
                    <Text className="text-[16px] font-semibold text-ink">{spotDisplayName(spot, i18n.language)}</Text>
                    <Text className="mt-0.5 text-[13px] text-subtle">{spot.category} · {spotDisplayArea(spot, i18n.language)}</Text>
                  </View>
                </Pressable>
                <Pressable hitSlop={8} onPress={() => removeSpotFromList(list.id, spot.id)} accessibilityLabel={t('lists.removeFromList')} accessibilityRole="button" className="h-8 w-8 items-center justify-center">
                  <Ionicons name="close-circle" size={22} color={colors.hairline} />
                </Pressable>
              </View>
            ))
          )}
        </ScrollView>

        {/* Add spots button */}
        <View style={{ position: 'absolute', bottom: 0, left: 0, right: 0, paddingHorizontal: 20, paddingBottom: 24, paddingTop: 12, backgroundColor: colors.base }}>
          <Pressable
            onPress={() => setShowAdd(true)}
            style={{
              height: 48, borderRadius: 24,
              backgroundColor: colors.primary,
              flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
            }}
          >
            <Ionicons name="add" size={20} color="#FFF" />
            <Text style={{ fontSize: 16, fontWeight: '700', color: '#FFF' }}>{t('lists.addSpots')}</Text>
          </Pressable>
        </View>

        {/* Add spots modal */}
        <AddSpotsModal
          visible={showAdd}
          onClose={() => setShowAdd(false)}
          listId={list.id}
          existingIds={list.spotIds}
          lang={i18n.language}
        />
      </SafeAreaView>
    </View>
  );
}

function AddSpotsModal({
  visible, onClose, listId, existingIds, lang,
}: {
  visible: boolean; onClose: () => void; listId: string; existingIds: string[]; lang: string;
}) {
  const { t } = useTranslation();
  const { savedSpotIds, spots, addSpotToList } = useApp();

  const available = useMemo(
    () => spots.filter((s) => savedSpotIds.includes(s.id) && !existingIds.includes(s.id)),
    [spots, savedSpotIds, existingIds],
  );

  const handleAdd = (spotId: string) => {
    addSpotToList(listId, spotId);
  };

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View className="flex-1 bg-base">
        <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
          <View className="flex-row items-center justify-between px-5 pt-2">
            <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{t('lists.addSpots')}</Text>
            <Pressable hitSlop={12} onPress={onClose} accessibilityLabel={t('common.cancel')} accessibilityRole="button">
              <Ionicons name="close" size={24} color={colors.subtle} />
            </Pressable>
          </View>

          <ScrollView className="flex-1 px-5 mt-4" showsVerticalScrollIndicator={false} contentContainerStyle={{ paddingBottom: 24 }}>
            {available.length === 0 ? (
              <Text className="mt-10 text-center text-[15px] text-subtle">{t('lists.noMoreSpots')}</Text>
            ) : (
              available.map((spot) => (
                <View
                  key={spot.id}
                  className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
                  style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
                >
                  <SpotThumb emoji={spot.emoji} category={spot.category} size={44} radius={10} photoUrl={spot.photoUrl} />
                  <View className="ml-3 flex-1">
                    <Text className="text-[15px] font-semibold text-ink">{spotDisplayName(spot, lang)}</Text>
                    <Text className="mt-0.5 text-[12px] text-subtle">{spot.category} · {spotDisplayArea(spot, lang)}</Text>
                  </View>
                  <Pressable
                    onPress={() => handleAdd(spot.id)}
                    style={{
                      height: 32, paddingHorizontal: 14, borderRadius: 16,
                      backgroundColor: colors.primarySoft,
                      alignItems: 'center', justifyContent: 'center',
                    }}
                  >
                    <Text style={{ fontSize: 13, fontWeight: '700', color: colors.primary }}>+ {t('import.add')}</Text>
                  </Pressable>
                </View>
              ))
            )}
          </ScrollView>
        </SafeAreaView>
      </View>
    </Modal>
  );
}
