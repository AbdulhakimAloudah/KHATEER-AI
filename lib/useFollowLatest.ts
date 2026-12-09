import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native';
import { isNearLatest } from './assistantPresentation';

export function useFollowLatest() {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const follow = useRef(true);
  const manual = useRef(false);
  const frame = useRef<number | null>(null);
  const [atLatest, setAtLatest] = useState(true);

  function cancelFrame() {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }
  useEffect(() => () => cancelFrame(), []);

  function contentChanged() {
    if (!follow.current) return;
    cancelFrame();
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (follow.current) scroll.current?.scrollToEnd({ animated: false });
    });
  }
  function onScroll({ nativeEvent }: NativeSyntheticEvent<NativeScrollEvent>) {
    if (!manual.current) return;
    const nearEnd = isNearLatest(nativeEvent.contentOffset.y, nativeEvent.layoutMeasurement.height, nativeEvent.contentSize.height);
    follow.current = nearEnd;
    setAtLatest(nearEnd);
  }
  function onScrollBeginDrag() {
    cancelFrame();
    manual.current = true;
    follow.current = false;
  }
  function jumpTo(y: number) {
    cancelFrame();
    manual.current = false;
    follow.current = false;
    setAtLatest(false);
    scroll.current?.scrollTo({ y: Math.max(0, y - 6), animated: true });
  }
  function returnToLatest() {
    manual.current = false;
    follow.current = true;
    setAtLatest(true);
    contentChanged();
  }
  return {
    atLatest, jumpTo, returnToLatest,
    scrollProps: {
      ref: scroll, onScroll, onScrollBeginDrag, onScrollEndDrag: onScroll,
      onContentSizeChange: contentChanged, onLayout: contentChanged, scrollEventThrottle: 32,
    },
  };
}
