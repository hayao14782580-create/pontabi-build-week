import { useRef, useState } from 'react';
import { View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, type SharedValue } from 'react-native-reanimated';

type Props<T> = {
  data: T[];
  keyOf: (item: T) => string;
  renderItem: (item: T, index: number, dragging: boolean) => React.ReactNode;
  onReorder: (orderedKeys: string[]) => void;
  // Long-press duration (ms) before a drag activates.
  longPressMs?: number;
};

// A minimal long-press drag-to-reorder list. The lifted row follows the finger;
// the new index is computed on release from measured row heights (handles
// variable-height rows). Tuned for short lists (a trip day = a handful of spots).
export function DraggableList<T>({ data, keyOf, renderItem, onReorder, longPressMs = 180 }: Props<T>) {
  const heights = useRef<Record<string, number>>({});
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const dragY = useSharedValue(0);
  const activeIndexSV = useSharedValue(-1);

  const commit = (from: number, dy: number) => {
    const order = data.map(keyOf);
    if (from < 0 || from >= order.length) return;
    const hs = order.map((k) => heights.current[k] ?? 80);
    let top = 0;
    for (let j = 0; j < from; j++) top += hs[j];
    const center = top + hs[from] / 2 + dy;

    let to = 0;
    let acc = 0;
    for (let j = 0; j < order.length; j++) {
      if (center > acc + hs[j] / 2) to = j;
      acc += hs[j];
    }
    if (to === from) return;
    const next = [...order];
    const [moved] = next.splice(from, 1);
    next.splice(to, 0, moved);
    onReorder(next);
  };

  return (
    <View>
      {data.map((item, index) => (
        <Row
          key={keyOf(item)}
          index={index}
          itemKey={keyOf(item)}
          dragY={dragY}
          activeIndexSV={activeIndexSV}
          dragging={activeKey === keyOf(item)}
          longPressMs={longPressMs}
          onMeasure={(h) => (heights.current[keyOf(item)] = h)}
          onStart={() => setActiveKey(keyOf(item))}
          onEnd={(dy) => commit(index, dy)}
          onFinalize={() => setActiveKey(null)}
        >
          {renderItem(item, index, activeKey === keyOf(item))}
        </Row>
      ))}
    </View>
  );
}

function Row({
  index,
  dragY,
  activeIndexSV,
  dragging,
  longPressMs,
  onMeasure,
  onStart,
  onEnd,
  onFinalize,
  children,
}: {
  index: number;
  itemKey: string;
  dragY: SharedValue<number>;
  activeIndexSV: SharedValue<number>;
  dragging: boolean;
  longPressMs: number;
  onMeasure: (h: number) => void;
  onStart: () => void;
  onEnd: (dy: number) => void;
  onFinalize: () => void;
  children: React.ReactNode;
}) {
  const pan = Gesture.Pan()
    .activateAfterLongPress(longPressMs)
    .onStart(() => {
      activeIndexSV.value = index;
      dragY.value = 0;
      runOnJS(onStart)();
    })
    .onUpdate((e) => {
      dragY.value = e.translationY;
    })
    .onEnd((e) => {
      // Reset transform immediately to avoid a flash of the old position
      // before the parent re-renders with the new order.
      activeIndexSV.value = -1;
      dragY.value = 0;
      runOnJS(onEnd)(e.translationY);
    })
    .onFinalize(() => {
      activeIndexSV.value = -1;
      dragY.value = 0;
      runOnJS(onFinalize)();
    });

  const style = useAnimatedStyle(() => {
    const active = activeIndexSV.value === index;
    return {
      transform: [{ translateY: active ? dragY.value : 0 }, { scale: active ? 1.03 : 1 }],
      zIndex: active ? 20 : 0,
      shadowColor: '#000',
      shadowOpacity: active ? 0.18 : 0,
      shadowRadius: active ? 12 : 0,
      shadowOffset: { width: 0, height: active ? 6 : 0 },
    };
  });

  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={style} onLayout={(e) => onMeasure(e.nativeEvent.layout.height)}>
        {children}
      </Animated.View>
    </GestureDetector>
  );
}
