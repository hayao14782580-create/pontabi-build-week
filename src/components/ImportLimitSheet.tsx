import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { isSubscriptionReady, subscribeSubscriptionStatus } from '../lib/subscriptionStatus';
import { colors, fonts } from '../theme/colors';

type ImportLimitSheetProps = {
  visible: boolean;
  title: string;
  body: string;
  dismissLabel: string;
  upgradeLabel: string;
  rewardLabel: string;
  rewardLoadingLabel: string;
  rewardBusy?: boolean;
  rewardError?: string | null;
  rewardEnabled?: boolean;
  benefit1?: string;
  benefit2?: string;
  onDismiss: () => void;
  onUpgrade: () => void;
  onReward: () => void;
};

export function ImportLimitSheet({
  visible,
  title,
  body,
  dismissLabel,
  upgradeLabel,
  rewardLabel,
  rewardLoadingLabel,
  rewardBusy = false,
  rewardError,
  rewardEnabled = true,
  benefit1,
  benefit2,
  onDismiss,
  onUpgrade,
  onReward,
}: ImportLimitSheetProps) {
  // React Native Modal renders in a separate native root. SafeAreaView inside
  // that root can briefly report zero insets, so capture them from the parent
  // screen and apply them explicitly.
  const insets = useSafeAreaInsets();
  const { t } = useTranslation();
  const [subscriptionReady, setSubscriptionReady] = useState(isSubscriptionReady);
  const showReward = subscriptionReady && rewardEnabled;

  useEffect(() => subscribeSubscriptionStatus(setSubscriptionReady), []);

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="fullScreen" onRequestClose={onDismiss}>
      <View
        style={{
          flex: 1,
          paddingTop: insets.top,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          backgroundColor: colors.base,
        }}
      >
        <View style={{ height: 48, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={dismissLabel}
            hitSlop={12}
            onPress={onDismiss}
            disabled={rewardBusy}
          >
            <Text style={{ fontSize: 16, color: colors.subtle }}>{t('paywall.close')}</Text>
          </Pressable>
          <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>Premium</Text>
          <View style={{ width: 48 }} />
        </View>
        <ScrollView
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingTop: 28, paddingHorizontal: 24, paddingBottom: 32 }}
        >

          <View
            style={{
              width: 44,
              height: 44,
              marginTop: 0,
              borderRadius: 12,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: colors.primarySoft,
            }}
          >
            <Ionicons name="sparkles" size={22} color={colors.primary} />
          </View>

          <Text style={{ marginTop: 14, fontFamily: fonts.serif, fontSize: 22, fontWeight: '700', color: colors.ink }}>
            {title}
          </Text>
          <Text style={{ marginTop: 8, fontSize: 14, lineHeight: 21, color: colors.subtle }}>{body}</Text>

          <View style={{ marginTop: 20, gap: 9 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name="checkmark-circle" size={18} color={colors.success} />
              <Text style={{ flex: 1, fontSize: 14, color: colors.ink }}>{benefit1 ?? t('import.limitBenefit1')}</Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Ionicons name="checkmark-circle" size={18} color={colors.success} />
              <Text style={{ flex: 1, fontSize: 14, color: colors.ink }}>{benefit2 ?? t('import.limitBenefit2')}</Text>
            </View>
          </View>

          {rewardError ? (
            <Text style={{ marginTop: 16, fontSize: 13, lineHeight: 19, color: colors.primaryDark }}>{rewardError}</Text>
          ) : null}

          {showReward ? (
            <Pressable
              accessibilityRole="button"
              onPress={onReward}
              disabled={rewardBusy}
              style={{
                width: '100%',
                height: 50,
                marginTop: 24,
                borderRadius: 10,
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: colors.primary,
                opacity: rewardBusy ? 0.72 : 1,
              }}
            >
              {rewardBusy ? (
                <ActivityIndicator size="small" color={colors.white} />
              ) : (
                <Ionicons name="play-circle-outline" size={20} color={colors.white} />
              )}
              <Text style={{ marginLeft: 7, fontSize: 16, fontWeight: '700', color: colors.white }}>
                {rewardBusy ? rewardLoadingLabel : rewardLabel}
              </Text>
            </Pressable>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={onUpgrade}
            disabled={rewardBusy}
            style={{
              width: '100%',
              height: 48,
              marginTop: showReward ? 9 : 24,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: colors.primary,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <Ionicons name="arrow-up-circle-outline" size={19} color={colors.primary} />
            <Text style={{ marginLeft: 7, fontSize: 15, fontWeight: '700', color: colors.primary }}>{upgradeLabel}</Text>
          </Pressable>
        </ScrollView>
      </View>
    </Modal>
  );
}
