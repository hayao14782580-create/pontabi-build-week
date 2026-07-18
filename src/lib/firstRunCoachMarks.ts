import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useRef, useState } from 'react';

export type FirstRunCoachMark = 'place-add' | 'trip-create';

const ELIGIBLE_KEY = '@pontabi/first-run-coach-marks/v1/eligible';
const seenKey = (id: FirstRunCoachMark) => `@pontabi/first-run-coach-marks/v1/seen/${id}`;

/**
 * Called only when the real onboarding finishes. Existing users therefore do
 * not suddenly receive beginner hints after updating the app.
 */
export async function prepareFirstRunCoachMarks(): Promise<void> {
  try {
    await AsyncStorage.multiRemove([seenKey('place-add'), seenKey('trip-create')]);
    await AsyncStorage.setItem(ELIGIBLE_KEY, '1');
  } catch {
    // Coach marks are optional UI; onboarding must never fail because storage
    // is unavailable.
  }
}

async function markSeen(id: FirstRunCoachMark): Promise<void> {
  try {
    await AsyncStorage.setItem(seenKey(id), '1');
    const other: FirstRunCoachMark = id === 'place-add' ? 'trip-create' : 'place-add';
    if ((await AsyncStorage.getItem(seenKey(other))) === '1') {
      await AsyncStorage.removeItem(ELIGIBLE_KEY);
    }
  } catch {
    // Never block the target action for a non-essential persistence failure.
  }
}

export function useFirstRunCoachMark(id: FirstRunCoachMark, enabled = true) {
  const [visible, setVisible] = useState(false);
  const resolved = useRef(false);

  useEffect(() => {
    if (!enabled || resolved.current) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    void (async () => {
      try {
        const values = await AsyncStorage.multiGet([ELIGIBLE_KEY, seenKey(id)]);
        const eligible = values[0]?.[1] === '1';
        const seen = values[1]?.[1] === '1';
        resolved.current = true;
        if (!eligible || seen || cancelled) return;
        timer = setTimeout(() => {
          if (!cancelled) setVisible(true);
        }, 650);
      } catch {
        resolved.current = true;
      }
    })();

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [enabled, id]);

  const dismiss = useCallback(() => {
    setVisible(false);
    resolved.current = true;
    void markSeen(id);
  }, [id]);

  return { visible, dismiss };
}
