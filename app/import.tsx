import { Ionicons } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { CtaButton } from '../src/components/CtaButton';
import { ImportLimitSheet } from '../src/components/ImportLimitSheet';
import { SpotThumb } from '../src/components/SpotThumb';
import { spotDisplayName, type SaveSource } from '../src/data/spots';
import {
  analyzeImage,
  analyzeText,
  analyzeUrl,
  detectSource,
  searchPlaces,
  type Candidate,
  type SpotLookup,
} from '../src/lib/importSpot';
import { FREE_IMPORTS, type PlanId } from '../src/config';
import { showRewardedAd } from '../src/lib/rewardedAds';
import { canImport, canWatchRewardedImport, getActivePlan, grantRewardedImports, recordImport, remainingImports } from '../src/lib/usage';
import { useApp } from '../src/store/AppStore';
import { colors } from '../src/theme/colors';

type Mode = 'url' | 'notes' | 'search' | 'screenshots';

// Per-mode UI config. `multi` modes resolve a list of candidates the user
// multi-selects; `url` resolves one post (auto-pin / confirm / none).
const MODES: Record<Mode, { icon: keyof typeof Ionicons.glyphMap; multi: boolean; multiline: boolean }> = {
  url: { icon: 'link', multi: false, multiline: false },
  notes: { icon: 'document-text-outline', multi: true, multiline: true },
  search: { icon: 'search', multi: true, multiline: false },
  screenshots: { icon: 'image-outline', multi: true, multiline: false },
};

type Phase =
  | { kind: 'idle' }
  | { kind: 'analyzing' }
  | { kind: 'confirm'; candidate: Candidate; alternatives: Candidate[] } // url: single
  | { kind: 'list'; candidates: Candidate[] } // multi modes
  | { kind: 'none'; message: string }
  | { kind: 'error'; message: string } // unexpected failure (network / crash)
  | { kind: 'saved'; spotIds: string[] };

export default function ImportScreen() {
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const { addSpot, getSpot, isSaved, lists, addSpotToList } = useApp();
  const lookup: SpotLookup = getSpot;

  const params = useLocalSearchParams<{ mode?: string; url?: string; limitPreview?: string }>();
  const mode: Mode = (['url', 'notes', 'search', 'screenshots'].includes(params.mode ?? '')
    ? params.mode
    : 'url') as Mode;
  const cfg = MODES[mode];

  const [text, setText] = useState('');
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [remaining, setRemaining] = useState<number>(FREE_IMPORTS);
  const [limitSheetVisible, setLimitSheetVisible] = useState(false);
  const [rewardBusy, setRewardBusy] = useState(false);
  const [rewardError, setRewardError] = useState<string | null>(null);
  const [limitPlan, setLimitPlan] = useState<PlanId>('free');
  const [rewardEnabled, setRewardEnabled] = useState(false);

  const tk = (k: string) => t(`import.modes.${mode}.${k}`);

  const openLimitSheet = async () => {
    const [plan, canReward] = await Promise.all([getActivePlan(), canWatchRewardedImport()]);
    setLimitPlan(plan);
    setRewardEnabled(canReward);
    setRewardError(null);
    setLimitSheetVisible(true);
  };

  // Load remaining imports count
  useEffect(() => { remainingImports().then(setRemaining); }, []);

  useEffect(() => {
    if (__DEV__ && params.limitPreview === '1') void openLimitSheet();
  }, [params.limitPreview]);

  // Arriving from the Add tab's paste form: prefill the URL and analyze it.
  useEffect(() => {
    if (mode === 'url' && params.url) {
      setText(params.url);
      run(params.url);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Gate analysis on the monthly import quota so we never spend a Places API
  // call (or spin the analyzer) for a user who can't save the result. Returns
  // true when analysis may proceed. On a hit, offers the paywall.
  const guardImportQuota = async (): Promise<boolean> => {
    const ok = await canImport();
    if (!ok) {
      await openLimitSheet();
    }
    return ok;
  };

  const watchAdForImports = async () => {
    if (rewardBusy) return;
    setRewardBusy(true);
    setRewardError(null);
    const result = await showRewardedAd('import');
    if (result === 'earned') {
      try {
        const nextRemaining = await grantRewardedImports(3);
        if (nextRemaining <= 0) {
          setRewardEnabled(false);
          setRewardError(t('trip.rewardLimitReached'));
          setRewardBusy(false);
          return;
        }
        setRemaining(nextRemaining);
        setLimitSheetVisible(false);
        Alert.alert(t('import.rewardGrantedCount', { count: Math.min(3, nextRemaining) }));
      } catch (error) {
        console.warn('[import] failed to grant rewarded imports', error);
        setRewardError(t('import.rewardAdError'));
      }
    } else if (result === 'unavailable') {
      setRewardError(t('import.rewardAdError'));
    }
    setRewardBusy(false);
  };

  const pickAndAnalyzeImages = async () => {
    // Check the quota before opening the picker / spending an API call.
    if (!(await guardImportQuota())) return;

    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      Alert.alert(t('import.permissionTitle'), t('import.permissionBody'));
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsMultipleSelection: true,
      quality: 0.8,
      selectionLimit: 5,
    });

    if (result.canceled || !result.assets?.length) return;

    setPhase({ kind: 'analyzing' });

    try {
      const allCandidates: Candidate[] = [];
      const seen = new Set<string>();
      let networkError = false;
      for (const asset of result.assets) {
        const res = await analyzeImage(asset.uri, lookup);
        if (res.status === 'error') { networkError = true; continue; }
        for (const c of res.candidates) {
          if (!seen.has(c.id)) {
            seen.add(c.id);
            allCandidates.push(c);
          }
        }
      }

      if (allCandidates.length === 0) {
        setPhase(networkError
          ? { kind: 'error', message: 'import.error.network' }
          : { kind: 'none', message: t('import.noneBody') });
        return;
      }
      setSelected(new Set(allCandidates.map((c) => c.id)));
      setPhase({ kind: 'list', candidates: allCandidates });
    } catch {
      // Unexpected failure — surface a retryable error instead of an endless spinner.
      setPhase({ kind: 'error', message: 'import.error.generic' });
    }
  };

  const run = async (urlOverride?: string) => {
    // Enforce the monthly import quota before analyzing (route to paywall on hit).
    if (!(await guardImportQuota())) return;

    setPhase({ kind: 'analyzing' });

    try {
      // --- single-result (url) ---
      if (mode === 'url') {
        const input = (typeof urlOverride === 'string' ? urlOverride : text).trim();
        if (!input) { setPhase({ kind: 'idle' }); return; }
        const result = await analyzeUrl(input, lookup);
        if (result.status === 'none') {
          setPhase({ kind: 'none', message: result.message });
          return;
        }
        if (result.status === 'found' && result.autoConfirm) {
          if (!isSaved(result.candidate.id)) {
            const ok = await recordImport();
            if (!ok) {
              setPhase({ kind: 'idle' });
              await openLimitSheet();
              return;
            }
          }
          // Surface the authenticated Places photo immediately. AppStore
          // persists it to public storage and swaps the URL in the background.
          await addSpot(result.candidate, result.candidate.address, result.source, input, result.candidate.sourceTitle);
          setPhase({ kind: 'saved', spotIds: [result.candidate.id] });
          return;
        }
        setSelected(new Set([result.candidate.id]));
        setPhase({ kind: 'confirm', candidate: result.candidate, alternatives: result.alternatives });
        return;
      }

      // --- multi-result (notes / search) ---
      const res =
        mode === 'notes'
          ? await analyzeText(text, lookup)
          : await searchPlaces(text, lookup);
      if (res.status === 'error') {
        setPhase({ kind: 'error', message: res.message });
        return;
      }
      if (res.candidates.length === 0) {
        setPhase({ kind: 'none', message: t('import.noneBody') });
        return;
      }
      setSelected(new Set(res.candidates.map((c) => c.id))); // default: all on
      setPhase({ kind: 'list', candidates: res.candidates });
    } catch {
      // Any unexpected throw resets the phase so the spinner never hangs forever.
      setPhase({ kind: 'error', message: 'import.error.generic' });
    }
  };

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });

  // Where the save came from, for the spot_saves event log.
  const saveSource: SaveSource = mode === 'url' ? detectSource(text) : mode;

  const confirmSingle = async () => {
    if (phase.kind !== 'confirm' || saving) return;
    setSaving(true);
    try {
      const all = [phase.candidate, ...phase.alternatives];
      const id = [...selected][0];
      const chosen = all.find((c) => c.id === id) ?? phase.candidate;
      if (!isSaved(chosen.id)) {
        const ok = await recordImport();
        if (!ok) {
          await openLimitSheet();
          return;
        }
      }
      // Save with the temporary Places URL now; permanent photo storage and
      // the visually-identical URL swap happen in AppStore's background task.
      await addSpot(chosen, chosen.address, saveSource, mode === 'url' ? text.trim() : undefined, chosen.sourceTitle);
      setPhase({ kind: 'saved', spotIds: [chosen.id] });
    } catch {
      setPhase({ kind: 'error', message: 'import.error.network' });
    } finally {
      setSaving(false);
    }
  };

  const saveSelected = async () => {
    if (phase.kind !== 'list' || saving) return;
    setSaving(true);
    try {
      const toSave = phase.candidates.filter((c) => selected.has(c.id));
      // Check remaining imports — refuse outright only when 0; otherwise
      // save as many as quota allows and show a partial-save alert.
      const allowed: Candidate[] = [];
      const savedIds: string[] = [];
      let slots = await remainingImports();
      for (const c of toSave) {
        if (!isSaved(c.id)) {
          if (slots === 0) break;
          if (slots > 0) slots--;
        }
        allowed.push(c);
      }

      for (const candidate of allowed) {
        if (!isSaved(candidate.id) && !(await recordImport())) {
          break;
        }
        await addSpot(candidate, candidate.address, saveSource, undefined, candidate.sourceTitle);
        savedIds.push(candidate.id);
      }
      if (savedIds.length < toSave.length) {
        const activePlan = await getActivePlan();
        Alert.alert(
          t('import.limitTitle'),
          t('import.partialSave', { saved: savedIds.length, total: toSave.length }),
          [
            { text: t('common.ok') },
            { text: t('trip.upgradeCta'), onPress: () => router.push(activePlan === 'free' ? '/paywall' : '/paywall?tier=premium_plus') },
          ],
        );
      }
      setPhase({ kind: 'saved', spotIds: savedIds });
    } catch {
      setPhase({ kind: 'error', message: 'import.error.network' });
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    setText('');
    setSelected(new Set());
    setPhase({ kind: 'idle' });
  };

  const canRun = (mode === 'screenshots' || text.trim().length > 0) && phase.kind !== 'analyzing';

  return (
    <View className="flex-1 bg-base">
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View className="flex-row items-center justify-between px-5 pt-2">
          <Text className="text-[22px] font-extrabold text-ink">{tk('title')}</Text>
          <Pressable hitSlop={12} onPress={() => router.back()} className="h-8 w-8 items-center justify-center">
            <Ionicons name="close" size={24} color={colors.subtle} />
          </Pressable>
        </View>

        {/* Input */}
        <View className="mt-4 px-5">
          {mode === 'screenshots' ? (
            <Pressable
              onPress={pickAndAnalyzeImages}
              className="flex-row items-center justify-center rounded-xl2 bg-card"
              style={{ height: 56, borderRadius: 16, borderWidth: 1, borderColor: colors.hairline }}
            >
              <Ionicons name="image-outline" size={20} color={colors.coral} />
              <Text className="ml-2 text-[15px] font-medium text-ink">{t('import.pickImage')}</Text>
            </Pressable>
          ) : (
            <View
              className="flex-row items-start rounded-xl2 bg-card px-3"
              style={{
                minHeight: 52,
                paddingVertical: cfg.multiline ? 10 : 0,
                borderRadius: 16,
                borderWidth: 1,
                borderColor: colors.hairline,
                alignItems: cfg.multiline ? 'flex-start' : 'center',
              }}
            >
              <Ionicons
                name={mode === 'url' ? sourceIconFor(text) : cfg.icon}
                size={20}
                color={colors.subtle}
                style={{ marginTop: cfg.multiline ? 2 : 0 }}
              />
              <TextInput
                value={text}
                onChangeText={setText}
                placeholder={tk('placeholder')}
                placeholderTextColor={colors.subtle}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType={mode === 'url' ? 'url' : 'default'}
                multiline={cfg.multiline}
                className="ml-2 flex-1 text-[15px] text-ink"
                style={cfg.multiline ? { minHeight: 96, textAlignVertical: 'top' } : undefined}
              />
            </View>
          )}
        </View>

        {/* Result area */}
        <ScrollView showsVerticalScrollIndicator={false} className="mt-3 flex-1 px-5" contentContainerStyle={{ paddingBottom: 12 }}>
          {phase.kind === 'idle' ? (
            <View className="mt-10 items-center px-6">
              <Ionicons name="sparkles-outline" size={32} color={colors.subtle} />
              <Text className="mt-3 text-center text-[14px] text-subtle">{tk('howto')}</Text>
            </View>
          ) : null}

          {phase.kind === 'analyzing' ? (
            <View className="mt-10 items-center">
              <ActivityIndicator color={colors.primary} />
              <Text className="mt-3 text-[14px] text-subtle">{t('import.analyzing')}</Text>
            </View>
          ) : null}

          {phase.kind === 'none' ? (
            <View className="mt-10 items-center px-6">
              <Ionicons name="help-circle-outline" size={32} color={colors.subtle} />
              <Text className="mt-3 text-[16px] font-bold text-ink">{t('import.noneTitle')}</Text>
              <Text className="mt-1 text-center text-[14px] text-subtle">
                {phase.message.startsWith('import.') ? t(phase.message) : phase.message}
              </Text>
            </View>
          ) : null}

          {phase.kind === 'error' ? (
            <View className="mt-10 items-center px-6">
              <Ionicons name="cloud-offline-outline" size={32} color={colors.subtle} />
              <Text className="mt-3 text-[16px] font-bold text-ink">{t('import.error.title')}</Text>
              <Text className="mt-1 text-center text-[14px] text-subtle">
                {phase.message.startsWith('import.') ? t(phase.message) : phase.message}
              </Text>
            </View>
          ) : null}

          {phase.kind === 'saved' ? (
            <View className="mt-10 items-center px-6">
              <Ionicons name="checkmark-circle" size={48} color={colors.success} />
              <Text className="mt-3 text-[20px] font-extrabold text-ink">
                {t('import.savedTitle', { count: phase.spotIds.length })}
              </Text>
              <Text className="mt-1 text-center text-[14px] text-subtle">
                {t('import.savedSub')}
              </Text>

              {/* Add to list */}
              {lists.length > 0 && (
                <View className="mt-6 w-full">
                  <Text className="mb-2 text-[14px] font-bold text-ink">{t('import.addToListQ')}</Text>
                  {lists.map((l) => (
                    <Pressable
                      key={l.id}
                      onPress={() => {
                        for (const sid of phase.spotIds) addSpotToList(l.id, sid);
                      }}
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        padding: 12,
                        marginBottom: 8,
                        borderRadius: 14,
                        borderWidth: 1,
                        borderColor: l.spotIds.some((sid) => phase.spotIds.includes(sid)) ? colors.primary : colors.hairline,
                        backgroundColor: colors.card,
                      }}
                    >
                      <Text style={{ fontSize: 20 }}>{l.emoji}</Text>
                      <Text style={{ marginLeft: 10, fontSize: 15, fontWeight: '600', color: colors.ink, flex: 1 }}>
                        {l.name}
                      </Text>
                      {l.spotIds.some((sid) => phase.spotIds.includes(sid)) ? (
                        <Ionicons name="checkmark-circle" size={22} color={colors.primary} />
                      ) : (
                        <Ionicons name="add-circle-outline" size={22} color={colors.subtle} />
                      )}
                    </Pressable>
                  ))}
                </View>
              )}
            </View>
          ) : null}

          {phase.kind === 'confirm' ? (
            <View>
              <Text className="mb-2 text-[18px] font-bold text-ink">{t('import.confirmQ')}</Text>
              {[phase.candidate, ...phase.alternatives].map((c) => (
                <CandidateRow key={c.id} c={c} on={selected.has(c.id)} radio onPress={() => setSelected(new Set([c.id]))} />
              ))}
            </View>
          ) : null}

          {phase.kind === 'list' ? (
            <View>
              <Text className="mb-2 text-[18px] font-bold text-ink">
                {t('import.foundCount', { count: phase.candidates.length })}
              </Text>
              {phase.candidates.map((c) => (
                <CandidateRow key={c.id} c={c} on={selected.has(c.id)} onPress={() => toggle(c.id)} />
              ))}
            </View>
          ) : null}
        </ScrollView>

        {/* Bottom action */}
        <View className="px-5 pb-4">
          {phase.kind === 'saved' ? (
            <CtaButton label={t('import.done')} variant="primary" onPress={() => router.replace({ pathname: '/(tabs)', params: { focusSpotId: phase.spotIds[0] } })} />
          ) : phase.kind === 'confirm' ? (
            <CtaButton label={t('import.useThis')} variant="primary" onPress={confirmSingle} />
          ) : phase.kind === 'list' ? (
            <CtaButton
              label={t('import.saveSelected', { count: selected.size })}
              variant={selected.size > 0 ? 'primary' : 'disabled'}
              onPress={saveSelected}
            />
          ) : phase.kind === 'none' || phase.kind === 'error' ? (
            <CtaButton label={t('import.tryAnother')} variant="primary" onPress={reset} />
          ) : (
            <CtaButton label={t('import.analyze')} variant={canRun ? 'primary' : 'disabled'} onPress={() => run()} />
          )}
        </View>
      </SafeAreaView>
      <ImportLimitSheet
        visible={limitSheetVisible}
        title={t('import.limitTitle')}
        body={t(limitPlan === 'free'
          ? (rewardEnabled ? 'import.limitBody' : 'import.freeMaxLimitBody')
          : 'import.premiumLimitBody')}
        dismissLabel={t('share.later')}
        upgradeLabel={t(limitPlan === 'free' ? 'trip.upgradeCta' : 'import.upgradePlusCta')}
        rewardLabel={t('import.rewardAd')}
        rewardLoadingLabel={t('import.rewardAdLoading')}
        rewardBusy={rewardBusy}
        rewardError={rewardError}
        rewardEnabled={rewardEnabled}
        onDismiss={() => setLimitSheetVisible(false)}
        onReward={watchAdForImports}
        onUpgrade={() => {
          setLimitSheetVisible(false);
          router.push(limitPlan === 'free' ? '/paywall' : '/paywall?tier=premium_plus');
        }}
      />
    </View>
  );
}

function sourceIconFor(url: string): keyof typeof Ionicons.glyphMap {
  const s = detectSource(url);
  return s === 'tiktok' ? 'logo-tiktok' : s === 'instagram' ? 'logo-instagram' : 'link';
}

function CandidateRow({ c, on, radio, onPress }: { c: Candidate; on: boolean; radio?: boolean; onPress: () => void }) {
  return (
    <Pressable
      onPress={onPress}
      className="mb-3 flex-row items-center rounded-xl2 bg-card p-3"
      style={{ borderRadius: 16, borderWidth: on ? 2 : 1, borderColor: on ? colors.primary : colors.hairline }}
    >
      {/* Emoji fallback only for unconfirmed candidates — avoid fetching the
          places-photo proxy before the user confirms. photoUrl is kept on
          the Candidate object for post-confirm upload. */}
      <SpotThumb emoji={c.emoji} category={c.category} size={48} radius={12} />
      <View className="ml-3 flex-1">
        <Text className="text-[16px] font-semibold text-ink" numberOfLines={1}>{c.name}</Text>
        <Text className="mt-0.5 text-[13px] text-subtle" numberOfLines={1}>{c.address}</Text>
      </View>
      <Ionicons
        name={on ? (radio ? 'checkmark-circle' : 'checkbox') : radio ? 'ellipse-outline' : 'square-outline'}
        size={24}
        color={on ? colors.primary : colors.hairline}
      />
    </Pressable>
  );
}
