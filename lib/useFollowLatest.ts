import { type ComponentRef, useCallback, useEffect, useRef, useState } from 'react';
import { type LayoutChangeEvent, type NativeScrollEvent, type NativeSyntheticEvent, type ScrollView } from 'react-native';
import { isNearLatest } from './assistantPresentation';

type ScrollEvent = NativeSyntheticEvent<NativeScrollEvent>;
const preserveVisibleContent = { minIndexForVisible: 0 };

export function useFollowLatest() {
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);
  const position = useRef({ offset: 0, viewport: 0, content: 0 });
  const follow = useRef(true);
  const gesture = useRef<'idle' | 'dragging' | 'released' | 'momentum'>('idle');
  const frame = useRef<number | null>(null);
  const [atLatest, setAtLatest] = useState(true);

  const cancelFrame = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  useEffect(() => cancelFrame, [cancelFrame]);

  function nearLatest() {
    const { offset, viewport, content } = position.current;
    return isNearLatest(offset, viewport, content);
  }

  const syncLayout = useCallback(() => {
    if (gesture.current === 'dragging' || gesture.current === 'momentum') return;
    if (!follow.current) {
      setAtLatest(nearLatest());
      return;
    }
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      if (!follow.current) return;
      gesture.current = 'idle';
      const { viewport, content } = position.current;
      position.current.offset = Math.max(0, content - viewport);
      scroll.current?.scrollToEnd({ animated: false });
      setAtLatest(true);
    });
  }, []);

  function updatePosition({ nativeEvent }: ScrollEvent) {
    position.current = { offset: nativeEvent.contentOffset.y, viewport: nativeEvent.layoutMeasurement.height, content: nativeEvent.contentSize.height };
    const near = nearLatest();
    if (gesture.current === 'dragging' || gesture.current === 'momentum') follow.current = near;
    setAtLatest(follow.current || near);
  }

  function onScrollBeginDrag() {
    cancelFrame();
    gesture.current = 'dragging';
    follow.current = false;
  }

  function onScrollEndDrag(event: ScrollEvent) {
    if (gesture.current !== 'dragging') return;
    updatePosition(event);
    gesture.current = 'released';
  }

  function onMomentumScrollBegin() {
    if (gesture.current === 'released') gesture.current = 'momentum';
  }

  function onMomentumScrollEnd(event: ScrollEvent) {
    updatePosition(event);
    if (gesture.current === 'momentum' || gesture.current === 'released') gesture.current = 'idle';
  }

  const jumpTo = useCallback((y: number) => {
    cancelFrame();
    gesture.current = 'idle';
    follow.current = false;
    const { viewport, content } = position.current;
    const offset = Math.max(0, Math.min(y - 6, content - viewport));
    position.current.offset = offset;
    setAtLatest(nearLatest());
    scroll.current?.scrollTo({ y: offset, animated: true });
  }, [cancelFrame]);

  const returnToLatest = useCallback(() => {
    gesture.current = 'idle';
    follow.current = true;
    syncLayout();
  }, [syncLayout]);

  function onContentSizeChange(_width: number, height: number) {
    position.current.content = height;
    syncLayout();
  }

  function onLayout({ nativeEvent }: LayoutChangeEvent) {
    position.current.viewport = nativeEvent.layout.height;
    syncLayout();
  }

  return {
    atLatest, jumpTo, returnToLatest,
    scrollProps: {
      ref: scroll, onScroll: updatePosition, onScrollBeginDrag, onScrollEndDrag, onMomentumScrollBegin, onMomentumScrollEnd,
      onContentSizeChange, onLayout, scrollEventThrottle: 32, showsVerticalScrollIndicator: true, persistentScrollbar: false,
      maintainVisibleContentPosition: atLatest ? undefined : preserveVisibleContent,
    },
  };
}
