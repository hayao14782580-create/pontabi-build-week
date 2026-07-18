import { Ionicons } from '@expo/vector-icons';
import { useEvent } from 'expo';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { VideoView, useVideoPlayer, type VideoPlayer } from 'expo-video';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FlatList,
  AppState,
  Image,
  Linking,
  Pressable,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type ImageSourcePropType,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { colors, fonts } from '../src/theme/colors';

type GuideStep = {
  titleKey: string;
  descKey: string;
  poster: ImageSourcePropType;
  start: number;
  end: number;
};

type Platform = 'instagram' | 'tiktok';

const INSTAGRAM_DURATIONS = [2.833333, 2.833333, 4, 2.833333, 3.233333, 2.833333, 2.833333, 6];
// A frozen tail after every clip prevents the player from ever exposing the
// first frame of the next step while JavaScript seeks back to the loop start.
const SEGMENT_GUARD = 0.5;
const INSTAGRAM_TOTAL = INSTAGRAM_DURATIONS.reduce(
  (sum, duration) => sum + duration + SEGMENT_GUARD,
  0,
);

function timedSteps(
  steps: Array<Omit<GuideStep, 'start' | 'end'>>,
  durations: number[],
  initialOffset = 0,
): GuideStep[] {
  let cursor = initialOffset;
  return steps.map((step, index) => {
    const start = cursor;
    const end = start + (durations[index] ?? 0);
    cursor = end + SEGMENT_GUARD;
    return { ...step, start, end };
  });
}

const INSTAGRAM_STEPS: GuideStep[] = timedSteps([
  {
    titleKey: 'importGuide.guideStep1Title',
    descKey: 'importGuide.guideStep1Desc',
    poster: require('../assets/guide/instagram-step-1-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep2Title',
    descKey: 'importGuide.guideStep2Desc',
    poster: require('../assets/guide/instagram-step-2-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep3Title',
    descKey: 'importGuide.guideStep3Desc',
    poster: require('../assets/guide/instagram-step-3-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep4Title',
    descKey: 'importGuide.guideStep4Desc',
    poster: require('../assets/guide/instagram-step-4-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep5Title',
    descKey: 'importGuide.guideStep5Desc',
    poster: require('../assets/guide/instagram-step-5-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep6Title',
    descKey: 'importGuide.guideStep6Desc',
    poster: require('../assets/guide/instagram-step-6-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep7Title',
    descKey: 'importGuide.guideStep7Desc',
    poster: require('../assets/guide/instagram-step-7-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep8Title',
    descKey: 'importGuide.guideStep8Desc',
    poster: require('../assets/guide/instagram-step-8-focus.jpg'),
  },
], INSTAGRAM_DURATIONS);

const TIKTOK_STEPS: GuideStep[] = timedSteps([
  {
    titleKey: 'importGuide.guideStep1Title',
    descKey: 'importGuide.tiktokGuideStep1Desc',
    poster: require('../assets/guide/tiktok-step-1.jpg'),
  },
  {
    titleKey: 'importGuide.tiktokGuideStep2Title',
    descKey: 'importGuide.tiktokGuideStep2Desc',
    poster: require('../assets/guide/tiktok-step-2.jpg'),
  },
  {
    titleKey: 'importGuide.tiktokGuideStep3Title',
    descKey: 'importGuide.tiktokGuideStep3Desc',
    poster: require('../assets/guide/tiktok-step-3.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep4Title',
    descKey: 'importGuide.guideStep4Desc',
    poster: require('../assets/guide/instagram-step-4-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep5Title',
    descKey: 'importGuide.guideStep5Desc',
    poster: require('../assets/guide/instagram-step-5-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep6Title',
    descKey: 'importGuide.guideStep6Desc',
    poster: require('../assets/guide/instagram-step-6-focus.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep7Title',
    descKey: 'importGuide.guideStep7Desc',
    poster: require('../assets/guide/tiktok-step-7.jpg'),
  },
  {
    titleKey: 'importGuide.guideStep8Title',
    descKey: 'importGuide.guideStep8Desc',
    poster: require('../assets/guide/tiktok-step-8.jpg'),
  },
], [2.833333, 3.2, 2.833333, 2.833333, 3.233333, 2.833333, 2.833333, 6], INSTAGRAM_TOTAL);

function StepVideo({
  player,
  poster,
  showVideo,
  width,
  height,
}: {
  player: VideoPlayer;
  poster: ImageSourcePropType;
  showVideo: boolean;
  width: number;
  height: number;
}) {
  return (
    <View style={{ width, height }}>
      {!showVideo && (
        <Image
          source={poster}
          resizeMode="cover"
          style={{ position: 'absolute', inset: 0, width, height, zIndex: 1 }}
        />
      )}
      <VideoView
        player={player}
        nativeControls={false}
        contentFit="cover"
        style={{ width, height }}
      />
    </View>
  );
}

function StepMedia({
  step,
  active,
  player,
  showVideo,
  width,
  height,
}: {
  step: GuideStep;
  active: boolean;
  player: VideoPlayer;
  showVideo: boolean;
  width: number;
  height: number;
}) {
  return (
    <View
      style={{
        width,
        height,
        borderRadius: 18,
        overflow: 'hidden',
        borderWidth: 1,
        borderColor: colors.hairline,
        backgroundColor: '#111',
      }}
    >
      {active ? (
        <StepVideo
          player={player}
          poster={step.poster}
          showVideo={showVideo}
          width={width}
          height={height}
        />
      ) : (
        <Image source={step.poster} resizeMode="cover" style={{ width, height }} />
      )}
    </View>
  );
}

export default function ImportGuide() {
  const router = useRouter();
  const { width: screenWidth, height: screenHeight } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const { step, platform: requestedPlatform } = useLocalSearchParams<{ step?: string; platform?: Platform }>();
  const { t } = useTranslation();
  const [platform, setPlatform] = useState<Platform>('instagram');
  const [activeIndex, setActiveIndex] = useState(0);
  const [linkText, setLinkText] = useState('');
  const [renderedSegmentKey, setRenderedSegmentKey] = useState<string | null>(null);
  const [isAppActive, setIsAppActive] = useState(AppState.currentState === 'active');
  const flatRef = useRef<FlatList<GuideStep>>(null);
  const steps = platform === 'instagram' ? INSTAGRAM_STEPS : TIKTOK_STEPS;
  const activeStep = steps[activeIndex] ?? steps[0];
  const player = useVideoPlayer(require('../assets/guide/import-guide-all.mp4'), (instance) => {
    instance.loop = false;
    instance.muted = true;
    instance.timeUpdateEventInterval = 0.1;
  });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { currentTime } = useEvent(player, 'timeUpdate', {
    currentTime: player.currentTime,
    currentLiveTimestamp: null,
    currentOffsetFromLive: null,
    bufferedPosition: player.bufferedPosition,
  });
  const activeSegmentKey = `${platform}-${activeStep.start}`;
  // A frame rendered for the previous step must never uncover the VideoView
  // for the next step while the shared player is still seeking. Keeping the
  // rendered marker segment-specific guarantees that the poster remains above
  // the native view until the new segment has produced a real frame.
  const showVideo = renderedSegmentKey === activeSegmentKey && status === 'readyToPlay';
  const safeHeight = screenHeight - insets.top - insets.bottom;
  const videoWidth = Math.min(screenWidth - 120, 230, Math.max(150, (safeHeight - 320) * (400 / 868)));
  const videoHeight = videoWidth * (868 / 400);

  useEffect(() => {
    setRenderedSegmentKey(null);
    player.currentTime = activeStep.start;
    if (AppState.currentState === 'active') player.play();
  }, [activeStep.start, player]);

  useEffect(() => {
    if (isAppActive && status === 'readyToPlay' && !isPlaying) player.play();
  }, [isAppActive, isPlaying, player, status]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const active = nextState === 'active';
      setIsAppActive(active);
      if (active) {
        if (player.currentTime < activeStep.start || player.currentTime >= activeStep.end) {
          setRenderedSegmentKey(null);
          player.currentTime = activeStep.start;
        }
        player.play();
      }
    });
    return () => subscription.remove();
  }, [activeStep.end, activeStep.start, player]);

  useEffect(() => {
    if (currentTime >= activeStep.start + 0.05 && currentTime < activeStep.end) {
      setRenderedSegmentKey(activeSegmentKey);
    }
    if (isAppActive && currentTime >= activeStep.end - 0.05) {
      // Keep the VideoView uncovered during the seek. The composite asset has
      // a frozen guard frame here, so neither the poster nor the next step can
      // flash during a loop.
      player.currentTime = activeStep.start;
      player.play();
    }
  }, [activeSegmentKey, activeStep.end, activeStep.start, currentTime, isAppActive, player]);

  const goTo = (index: number) => {
    if (index >= 0 && index < steps.length) {
      setActiveIndex(index);
      flatRef.current?.scrollToIndex({ index, animated: true });
    }
  };

  const selectPlatform = (nextPlatform: Platform) => {
    if (nextPlatform === platform) return;
    setPlatform(nextPlatform);
    setActiveIndex(0);
    flatRef.current?.scrollToOffset({ offset: 0, animated: false });
  };

  useEffect(() => {
    const targetPlatform = requestedPlatform === 'instagram' || requestedPlatform === 'tiktok'
      ? requestedPlatform
      : platform;
    const targetSteps = targetPlatform === 'instagram' ? INSTAGRAM_STEPS : TIKTOK_STEPS;
    const requestedIndex = Number(step) - 1;
    const hasRequestedIndex = Number.isInteger(requestedIndex)
      && requestedIndex >= 0
      && requestedIndex < targetSteps.length;

    if (targetPlatform !== platform) {
      setPlatform(targetPlatform);
    }

    const targetIndex = hasRequestedIndex ? requestedIndex : 0;
    setActiveIndex(targetIndex);
    requestAnimationFrame(() => {
      flatRef.current?.scrollToIndex({ index: targetIndex, animated: false });
    });
  }, [requestedPlatform, step]);

  const handleContinue = () => {
    const url = linkText.trim();
    if (url) router.push(`/import?mode=url&url=${encodeURIComponent(url)}`);
  };

  const openSocialApp = () => {
    const url = platform === 'instagram' ? 'https://www.instagram.com/' : 'https://www.tiktok.com/';
    Linking.openURL(url).catch(() => {});
  };

  const closeGuide = () => {
    router.dismissTo('/(tabs)');
  };

  return (
    <View className="flex-1 bg-base">
      <SafeAreaView className="flex-1" edges={['top', 'bottom']}>
        <View className="flex-row items-center justify-between px-5 pt-2">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
            hitSlop={12}
            onPress={closeGuide}
            className="h-8 w-8 items-center justify-center"
          >
            <Ionicons name="chevron-back" size={24} color={colors.ink} />
          </Pressable>
          <Text style={{ fontFamily: fonts.serif, fontSize: 18, color: colors.ink, fontWeight: '700' }}>
            {t('importGuide.title')}
          </Text>
          <View style={{ width: 32 }} />
        </View>

        <View
          className="mx-5 mt-2 flex-row rounded-xl bg-card p-1"
          style={{ borderWidth: 1, borderColor: colors.hairline }}
        >
          {(['instagram', 'tiktok'] as const).map((item) => {
            const selected = platform === item;
            const isInstagram = item === 'instagram';
            return (
              <Pressable
                key={item}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                onPress={() => selectPlatform(item)}
                className="h-8 flex-1 flex-row items-center justify-center rounded-lg"
                style={{
                  gap: 6,
                  backgroundColor: selected ? (isInstagram ? '#E1306C' : '#000') : 'transparent',
                }}
              >
                <Ionicons
                  name={isInstagram ? 'logo-instagram' : 'logo-tiktok'}
                  size={16}
                  color={selected ? '#FFF' : colors.subtle}
                />
                <Text style={{ fontSize: 13, fontWeight: '700', color: selected ? '#FFF' : colors.subtle }}>
                  {isInstagram ? 'Instagram' : 'TikTok'}
                </Text>
              </Pressable>
            );
          })}
        </View>

        <FlatList
          ref={flatRef}
          data={steps}
          extraData={`${platform}-${activeIndex}`}
          initialNumToRender={steps.length}
          maxToRenderPerBatch={steps.length}
          removeClippedSubviews={false}
          windowSize={steps.length + 1}
          horizontal
          pagingEnabled
          showsHorizontalScrollIndicator={false}
          keyExtractor={(_, index) => `${platform}-${index}`}
          onMomentumScrollEnd={(event) => {
            const index = Math.round(event.nativeEvent.contentOffset.x / screenWidth);
            setActiveIndex(Math.max(0, Math.min(steps.length - 1, index)));
          }}
          getItemLayout={(_, index) => ({ length: screenWidth, offset: screenWidth * index, index })}
          renderItem={({ item, index }) => (
            <View style={{ width: screenWidth, flex: 1, alignItems: 'center', paddingTop: 8 }}>
              <Text style={{ fontSize: 11, fontWeight: '800', color: colors.primary, letterSpacing: 0 }}>
                {t('importGuide.stepCount', { current: index + 1, total: steps.length })}
              </Text>
              <View style={{ height: 66, width: screenWidth - 40, alignItems: 'center' }}>
                <Text
                  numberOfLines={2}
                  style={{
                    marginTop: 3,
                    fontFamily: fonts.serif,
                    fontSize: 18,
                    lineHeight: 22,
                    fontWeight: '700',
                    color: colors.ink,
                    textAlign: 'center',
                  }}
                >
                  {t(item.titleKey)}
                </Text>
                <Text
                  numberOfLines={2}
                  style={{ marginTop: 1, fontSize: 13, lineHeight: 17, color: colors.subtle, textAlign: 'center' }}
                >
                  {t(item.descKey)}
                </Text>
              </View>
              <StepMedia
                step={item}
                active={index === activeIndex}
                player={player}
                showVideo={showVideo}
                width={videoWidth}
                height={videoHeight}
              />
            </View>
          )}
        />

        <View className="flex-row items-center justify-between px-8" style={{ height: 42 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.back')}
            disabled={activeIndex === 0}
            onPress={() => goTo(activeIndex - 1)}
            style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', opacity: activeIndex === 0 ? 0 : 1 }}
          >
            <Ionicons name="chevron-back" size={22} color={colors.ink} />
          </Pressable>

          <View className="flex-row" style={{ gap: 6 }}>
            {steps.map((_, index) => (
              <Pressable
                key={index}
                accessibilityRole="button"
                accessibilityLabel={t('importGuide.goToStep', { step: index + 1 })}
                onPress={() => goTo(index)}
                style={{ width: 14, height: 20, alignItems: 'center', justifyContent: 'center' }}
              >
                <View
                  style={{
                    width: activeIndex === index ? 14 : 6,
                    height: 6,
                    borderRadius: 3,
                    backgroundColor: activeIndex === index ? colors.ink : colors.hairline,
                  }}
                />
              </Pressable>
            ))}
          </View>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.next')}
            disabled={activeIndex === steps.length - 1}
            onPress={() => goTo(activeIndex + 1)}
            style={{
              width: 36,
              height: 36,
              alignItems: 'center',
              justifyContent: 'center',
              opacity: activeIndex === steps.length - 1 ? 0 : 1,
            }}
          >
            <Ionicons name="chevron-forward" size={22} color={colors.ink} />
          </Pressable>
        </View>

        <View className="px-5 pb-3" style={{ gap: 8 }}>
          <Pressable
            accessibilityRole="button"
            onPress={openSocialApp}
            style={{
              height: 44,
              borderRadius: 8,
              backgroundColor: platform === 'instagram' ? '#E1306C' : '#000',
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: 'row',
              gap: 8,
            }}
          >
            <Ionicons name={platform === 'instagram' ? 'logo-instagram' : 'logo-tiktok'} size={19} color="#FFF" />
            <Text style={{ fontSize: 15, fontWeight: '700', color: '#FFF' }}>
              {platform === 'instagram' ? t('importGuide.openInstagram') : t('importGuide.openTikTok')}
            </Text>
          </Pressable>

          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              height: 42,
              borderRadius: 8,
              backgroundColor: colors.card,
              borderWidth: 1,
              borderColor: colors.hairline,
              paddingLeft: 13,
              paddingRight: 5,
            }}
          >
            <Ionicons name="link-outline" size={17} color={colors.subtle} />
            <TextInput
              value={linkText}
              onChangeText={setLinkText}
              onSubmitEditing={handleContinue}
              placeholder={t('importGuide.linkPlaceholder')}
              placeholderTextColor={colors.subtle}
              style={{ flex: 1, marginLeft: 8, fontSize: 14, color: colors.ink }}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              returnKeyType="go"
            />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('importGuide.continue')}
              disabled={!linkText.trim()}
              onPress={handleContinue}
              style={{
                width: 32,
                height: 32,
                borderRadius: 6,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: linkText.trim() ? colors.ink : colors.hairline,
              }}
            >
              <Ionicons name="arrow-forward" size={17} color={linkText.trim() ? '#FFF' : colors.subtle} />
            </Pressable>
          </View>
        </View>
      </SafeAreaView>
    </View>
  );
}
