import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Linking, Modal, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { SpotThumb } from '../../src/components/SpotThumb';
import { AuthenticatedImage } from '../../src/components/AuthenticatedImage';
import { fetchSpotSources, reportSpotSource, spotDisplayArea, spotDisplayName, type SpotSource } from '../../src/data/spots';
import { mapsDirectionsUrl } from '../../src/lib/geo';
import { useApp } from '../../src/store/AppStore';
import { colors, fonts } from '../../src/theme/colors';

function Row({ icon, label, value, onPress }: { icon: keyof typeof Ionicons.glyphMap; label: string; value: string; onPress?: () => void }) {
  return (
    <Pressable disabled={!onPress} onPress={onPress} className="flex-row items-center py-3">
      <Ionicons name={icon} size={18} color={colors.subtle} />
      <Text className="ml-3 w-20 text-[14px] text-subtle">{label}</Text>
      <Text className="flex-1 text-[15px]" style={{ color: onPress ? colors.primary : colors.ink }}>{value}</Text>
    </Pressable>
  );
}

export default function SpotDetail() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { t, i18n } = useTranslation();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { notes, setNote, isSaved, toggleSave, isBookmarked, toggleBookmark, lists, addSpotToList, removeSpotFromList, createList, getSpot } = useApp();

  const spot = getSpot(id);
  const [note, setLocalNote] = useState(() => (id && notes[id]) || '');
  const [listPicker, setListPicker] = useState(false);
  const [newListName, setNewListName] = useState('');
  const [sources, setSources] = useState<SpotSource[]>([]);
  const [sourcesExpanded, setSourcesExpanded] = useState(false);

  // Fetch community sources for this place.
  useEffect(() => {
    if (!id) return;
    let active = true;
    fetchSpotSources(id).then((r) => { if (active) setSources(r); }).catch(() => {});
    return () => { active = false; };
  }, [id]);

  if (!spot) {
    return (
      <View className="flex-1 items-center justify-center bg-base">
        <Text className="text-[16px] text-subtle">{t('spot.notFound')}</Text>
        <Pressable onPress={() => router.back()} className="mt-4 h-10 flex-row items-center rounded-full bg-card px-4" style={{ borderWidth: 1, borderColor: colors.hairline }}>
          <Ionicons name="chevron-back" size={18} color={colors.ink} />
          <Text className="ml-1 text-[14px] text-ink">{t('common.back')}</Text>
        </Pressable>
      </View>
    );
  }

  const saved = isSaved(spot.id);
  const bookmarked = isBookmarked(spot.id);

  const onChangeNote = (text: string) => {
    setLocalNote(text);
    setNote(spot.id, text);
  };

  return (
    <View className="flex-1 bg-base">
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View className="flex-row items-center justify-between px-5 pt-2">
          <Pressable hitSlop={12} onPress={() => router.back()} accessibilityLabel={t('common.back')} accessibilityRole="button" className="h-9 w-9 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
            <Ionicons name="chevron-back" size={22} color={colors.ink} />
          </Pressable>
          <Pressable hitSlop={12} onPress={() => toggleBookmark(spot.id)} accessibilityLabel={bookmarked ? t('spot.saved') : t('spot.save')} accessibilityRole="button" className="h-9 w-9 items-center justify-center rounded-full bg-card" style={{ borderWidth: 1, borderColor: colors.hairline }}>
            <Ionicons name={bookmarked ? 'bookmark' : 'bookmark-outline'} size={20} color={bookmarked ? colors.primary : colors.ink} />
          </Pressable>
        </View>

        <ScrollView showsVerticalScrollIndicator={false} className="flex-1 px-5" contentContainerStyle={{ paddingBottom: 24 }}>
          <View className="mt-3" style={{ width: '100%', height: 240 }}>
            <AuthenticatedImage
              uri={spot.photoUrl}
              style={{ width: '100%', height: 240, borderRadius: 20 }}
              fallback={(
                <View className="h-full items-center justify-center">
                  <SpotThumb emoji={spot.emoji} category={spot.category} size={200} radius={20} />
                </View>
              )}
            />
          </View>

          <Text className="mt-5 text-[28px] font-extrabold text-ink">{spotDisplayName(spot, i18n.language)}</Text>
          <View className="mt-2 flex-row items-center gap-3">
            {!!spot.rating && (
              <>
                <View className="flex-row items-center">
                  <Ionicons name="star" size={16} color={colors.warn} />
                  <Text className="ml-1 text-[15px] font-medium text-ink">{spot.rating}</Text>
                </View>
                <Text className="text-[15px] text-subtle">·</Text>
              </>
            )}
            <Text className="text-[15px] text-subtle">{spot.category}</Text>
            <Text className="text-[15px] text-subtle">·</Text>
            <Text className="text-[15px] text-subtle">{spotDisplayArea(spot, i18n.language)}</Text>
          </View>

          {/* Sources toggle + cards */}
          {(() => {
            // Build the effective source list: DB sources + local fallback.
            const allSources: SpotSource[] = sources.length > 0
              ? sources
              : spot.sourceUrl
                ? [{ source: spot.savedFrom, source_url: spot.sourceUrl, source_title: null, created_at: '' }]
                : [];
            if (allSources.length === 0) return null;
            const label = sourcesExpanded ? t('spot.hideSources') : t('spot.showSources');
            return (
              <View className="mt-4">
                <Pressable
                  onPress={() => setSourcesExpanded((v) => !v)}
                  className="flex-row items-center self-start rounded-full bg-card px-3 py-1.5"
                  style={{ borderWidth: 1, borderColor: colors.hairline }}
                >
                  {allSources.slice(0, 3).map((s, idx) => {
                    const icon: keyof typeof Ionicons.glyphMap =
                      s.source === 'instagram' ? 'logo-instagram' : s.source === 'tiktok' ? 'logo-tiktok' : 'link';
                    return <Ionicons key={idx} name={icon} size={14} color={colors.subtle} style={idx > 0 ? { marginLeft: 4 } : undefined} />;
                  })}
                  <Text className="ml-2 text-[13px] font-semibold text-subtle">
                    {label} {'\u00B7'} {allSources.length}
                  </Text>
                  <Ionicons name={sourcesExpanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.subtle} style={{ marginLeft: 4 }} />
                </Pressable>

                {sourcesExpanded && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mt-2" contentContainerStyle={{ gap: 10 }}>
                    {allSources.map((s, idx) => {
                      const platform = s.source === 'instagram' ? 'Instagram' : s.source === 'tiktok' ? 'TikTok' : 'Link';
                      const icon: keyof typeof Ionicons.glyphMap =
                        s.source === 'instagram' ? 'logo-instagram' : s.source === 'tiktok' ? 'logo-tiktok' : 'link';
                      return (
                        <Pressable
                          key={idx}
                          onPress={() => Linking.openURL(s.source_url)}
                          className="w-[200px] rounded-xl2 bg-card p-3"
                          style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
                        >
                          <View className="flex-row items-start justify-between">
                            <View className="flex-1 mr-1">
                              {s.source_title ? (
                                <Text className="text-[13px] text-ink" numberOfLines={2}>{s.source_title}</Text>
                              ) : (
                                <Text className="text-[13px] text-subtle" numberOfLines={2}>{s.source_url}</Text>
                              )}
                            </View>
                            <Pressable
                              hitSlop={8}
                              onPress={(e) => {
                                e.stopPropagation();
                                Alert.alert(
                                  t('spot.reportSource'),
                                  t('spot.reportSourceBody'),
                                  [
                                    { text: t('common.cancel'), style: 'cancel' },
                                    {
                                      text: t('spot.report'),
                                      style: 'destructive',
                                      onPress: () => {
                                        setSources((prev) => prev.filter((x) => x.source_url !== s.source_url));
                                        reportSpotSource(id, s.source_url).catch((err) => console.warn('[reportSource]', err));
                                      },
                                    },
                                  ],
                                );
                              }}
                            >
                              <Ionicons name="flag-outline" size={14} color={colors.hairline} />
                            </Pressable>
                          </View>
                          <View className="mt-2 flex-row items-center justify-between">
                            <View className="flex-row items-center">
                              <Ionicons name={icon} size={14} color={colors.subtle} />
                              <Text className="ml-1 text-[12px] text-subtle">{platform}</Text>
                            </View>
                            <Ionicons name="open-outline" size={14} color={colors.subtle} />
                          </View>
                        </Pressable>
                      );
                    })}
                  </ScrollView>
                )}
              </View>
            );
          })()}

          {/* Add to list */}
          <Pressable
            onPress={() => setListPicker(true)}
            className="mt-4 h-10 flex-row items-center self-start rounded-full bg-card px-4"
            style={{ borderWidth: 1, borderColor: colors.hairline }}
          >
            <Ionicons name="albums-outline" size={16} color={colors.primary} />
            <Text className="ml-2 text-[14px] font-semibold text-ink">{t('spot.addToList')}</Text>
          </Pressable>

          <Text className="mt-6 text-[18px] font-bold text-ink">{t('spot.about')}</Text>
          <View className="mt-2 rounded-xl2 bg-card p-4" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
            <Row icon="location-outline" label={t('spot.location')} value={spotDisplayArea(spot, i18n.language)} />
            {spot.website ? (
              <>
                <View className="h-[1px] bg-hairline" />
                <Row icon="globe-outline" label={t('spot.website')} value={spot.website!} onPress={() => { const w = spot.website!; Linking.openURL(/^https?:\/\//.test(w) ? w : `https://${w}`); }} />
              </>
            ) : null}
            {spot.phone ? (
              <>
                <View className="h-[1px] bg-hairline" />
                <Row icon="call-outline" label={t('spot.phone')} value={spot.phone} onPress={() => Linking.openURL(`tel:${spot.phone}`)} />
              </>
            ) : null}
          </View>

          {/* My Notes */}
          <Text className="mt-6 text-[18px] font-bold text-ink">{t('spot.myNotes')}</Text>
          <View className="mt-2 rounded-xl2 bg-card p-3" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
            <TextInput
              value={note}
              onChangeText={onChangeNote}
              placeholder={t('spot.notePrompt')}
              placeholderTextColor={colors.subtle}
              multiline
              className="min-h-[60px] text-[15px] text-ink"
              textAlignVertical="top"
            />
          </View>

        </ScrollView>

        <View className="flex-row gap-3 px-5 pb-4">
          <Pressable onPress={() => Linking.openURL(mapsDirectionsUrl(spot))} className="h-[52px] flex-1 flex-row items-center justify-center rounded-xl2 bg-card" style={{ borderRadius: 20, borderWidth: 1, borderColor: colors.hairline }}>
            <Ionicons name="navigate" size={18} color={colors.ink} />
            <Text className="ml-2 text-[16px] font-semibold text-ink">{t('spot.direction')}</Text>
          </Pressable>
          <Pressable onPress={() => toggleSave(spot.id)} className="h-[52px] flex-1 flex-row items-center justify-center rounded-xl2" style={{ borderRadius: 20, backgroundColor: saved ? colors.success : colors.primary }}>
            <Ionicons name={saved ? 'checkmark' : 'bookmark'} size={18} color="#FFFFFF" />
            <Text className="ml-2 text-[16px] font-semibold text-white">{saved ? t('spot.saved') : t('spot.save')}</Text>
          </Pressable>
        </View>
      </SafeAreaView>

      {/* List picker */}
      <Modal visible={listPicker} transparent animationType="fade" onRequestClose={() => setListPicker(false)}>
        <Pressable className="flex-1 justify-end" style={{ backgroundColor: 'rgba(0,0,0,0.25)' }} onPress={() => setListPicker(false)}>
          <View className="rounded-t-xl3 bg-base p-4" style={{ borderTopLeftRadius: 28, borderTopRightRadius: 28 }}>
            <Text className="mb-3 text-[18px] font-bold text-ink">{t('spot.addToList')}</Text>
            {lists.map((l) => {
              const inList = l.spotIds.includes(spot.id);
              return (
                <Pressable
                  key={l.id}
                  onPress={() => {
                    if (inList) removeSpotFromList(l.id, spot.id);
                    else addSpotToList(l.id, spot.id);
                  }}
                  className="mb-2 flex-row items-center rounded-xl2 bg-card p-3"
                  style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
                >
                  <Text className="text-[22px]">{l.emoji}</Text>
                  <Text className="ml-3 flex-1 text-[16px] font-semibold text-ink">{l.name}</Text>
                  <Ionicons name={inList ? 'checkmark-circle' : 'add-circle-outline'} size={22} color={inList ? colors.success : colors.primary} />
                </Pressable>
              );
            })}
            {/* Inline create-new-list row — always shown so the sheet is never a dead end */}
            <View className="mb-2 flex-row items-center rounded-xl2 bg-card px-3" style={{ borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}>
              <Ionicons name="add-circle-outline" size={20} color={colors.primary} />
              <TextInput
                value={newListName}
                onChangeText={setNewListName}
                placeholder={t('spot.newListPlaceholder')}
                placeholderTextColor={colors.subtle}
                className="ml-2 flex-1 py-3 text-[15px] text-ink"
                returnKeyType="done"
                onSubmitEditing={() => {
                  const trimmed = newListName.trim();
                  if (!trimmed) return;
                  const id = createList(trimmed, '📍');
                  addSpotToList(id, spot.id);
                  setNewListName('');
                  setListPicker(false);
                }}
              />
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t('lists.create')}
                onPress={() => {
                  const trimmed = newListName.trim();
                  if (!trimmed) return;
                  const id = createList(trimmed, '📍');
                  addSpotToList(id, spot.id);
                  setNewListName('');
                  setListPicker(false);
                }}
                style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 12, backgroundColor: newListName.trim() ? colors.primary : colors.hairline }}
              >
                <Text style={{ fontSize: 13, fontWeight: '700', color: newListName.trim() ? '#FFF' : colors.subtle }}>{t('lists.create')}</Text>
              </Pressable>
            </View>
            <View style={{ height: insets.bottom }} />
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}
