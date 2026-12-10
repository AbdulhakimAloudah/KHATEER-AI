import { AndroidHaptics, ImpactFeedbackStyle, impactAsync, performAndroidHapticsAsync } from 'expo-haptics';
import { useKeepAwake } from 'expo-keep-awake';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, PanResponder, Platform, Pressable, StyleSheet, type StyleProp, View, type ViewStyle } from 'react-native';
import { readConversationSplit, saveConversationSplit, transcriptHeight } from './assistantPreferences';

const amber = '#FFBE60';
const ink = '#302B25';
const handleHeight = 40;

type Icon = 'down' | 'up' | 'link' | 'mic' | 'stop' | 'expand';

export function ConversationIcon({ name, color = amber }: { name: Icon; color?: string }) {
  if (name === 'link') {
    return <View style={styles.linkIcon}>
      <View style={[styles.linkRing, { left: 0, borderColor: color }]} />
      <View style={[styles.linkRing, { right: 0, borderColor: color }]} />
    </View>;
  }
  if (name === 'mic') {
    return <View style={styles.micIcon}>
      <View style={[styles.micHead, { borderColor: color }]} />
      <View style={[styles.micBracket, { borderColor: color }]} />
      <View style={[styles.micStem, { backgroundColor: color }]} />
    </View>;
  }
  if (name === 'stop') return <View style={[styles.stop, { backgroundColor: color }]} />;
  if (name === 'expand') return <View style={[styles.reset, { borderColor: color }]} />;
  return <View style={styles.chevronBox}>
    <View style={[styles.chevron, { borderColor: color, transform: [{ rotate: name === 'down' ? '45deg' : '-135deg' }] }]} />
  </View>;
}

export function LatestButton({ visible, label, onPress }: { visible: boolean; label: string; onPress: () => void }) {
  if (!visible) return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress} hitSlop={5} style={styles.latest}>
    <ConversationIcon name="down" />
  </Pressable>;
}

function AwakeWhileMounted() {
  useKeepAwake(undefined, { suppressDeactivateWarnings: true });
  return null;
}

export function RecordingButton({ listening, starting, onMic, onStop }: {
  listening: boolean; starting: boolean; onMic: () => void; onStop: () => void;
}) {
  const [foreground, setForeground] = useState(AppState.currentState == null || AppState.currentState === 'active');
  const previous = useRef(listening);
  useEffect(() => {
    const listener = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    return () => listener.remove();
  }, []);
  useEffect(() => {
    if (previous.current === listening) return;
    previous.current = listening;
    if (!foreground) return;
    const feedback = Platform.OS === 'android'
      ? performAndroidHapticsAsync(listening ? AndroidHaptics.Toggle_On : AndroidHaptics.Toggle_Off)
      : impactAsync(ImpactFeedbackStyle.Light);
    void feedback.catch(() => {});
  }, [foreground, listening]);

  return <View style={styles.micDock}>
    {foreground && listening && <AwakeWhileMounted />}
    <Pressable accessibilityRole="button" accessibilityLabel={listening ? 'إيقاف الاستماع' : 'بدء الاستماع'}
      accessibilityState={{ busy: starting, disabled: starting }} disabled={starting}
      onPress={listening ? onStop : onMic} style={[styles.mic, listening && styles.micActive, starting && styles.micStarting]}>
      <ConversationIcon name={listening ? 'stop' : 'mic'} color={ink} />
    </Pressable>
    {listening && <View pointerEvents="none" style={styles.recordingDot} />}
  </View>;
}

export function ConversationSplit({ transcript, assistant, style }: {
  transcript: ReactNode; assistant: ReactNode; style?: StyleProp<ViewStyle>;
}) {
  const [height, setHeight] = useState(0);
  const [savedRatio, setSavedRatio] = useState(readConversationSplit);
  const [dragRatio, setDragRatio] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<'transcript' | 'assistant' | null>(null);

  const available = Math.max(0, height - handleHeight);
  const ratio = dragRatio ?? (expanded === 'transcript' ? 0.8 : expanded === 'assistant' ? 0.2 : savedRatio);
  const top = transcriptHeight(available, ratio);
  const layout = useRef({ available, top });
  layout.current = { available, top };
  const start = useRef(0);

  function saveRatio(next: number) {
    const ratio = Math.max(0.2, Math.min(0.8, next));
    setSavedRatio(ratio);
    setExpanded(null);
    saveConversationSplit(ratio);
  }

  const grip = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => { start.current = layout.current.top; },
    onPanResponderMove: (_event, gesture) => {
      if (layout.current.available && Math.abs(gesture.dy) > 2) {
        setDragRatio((start.current + gesture.dy) / layout.current.available);
      } else setDragRatio(null);
    },
    onPanResponderRelease: (_event, gesture) => {
      const { available } = layout.current;
      if (available && Math.abs(gesture.dy) > 2) saveRatio((start.current + gesture.dy) / available);
      setDragRatio(null);
    },
    onPanResponderTerminate: () => setDragRatio(null),
    onPanResponderTerminationRequest: () => true,
  }), []);

  return <View style={[styles.split, style]} onLayout={({ nativeEvent }) => setHeight(nativeEvent.layout.height)}>
    <View style={height > 0 ? [styles.upper, { height: top }] : styles.lower}>{transcript}</View>
    <View style={styles.separator}>
      <View pointerEvents="none" style={styles.separatorLine} />
      <Pressable accessibilityRole="button" accessibilityLabel={expanded === 'assistant' ? 'استعادة توزيع المساحات' : 'توسيع مساحة المساعد'}
        onPress={() => setExpanded(expanded === 'assistant' ? null : 'assistant')} style={styles.expand}>
        <ConversationIcon name={expanded === 'assistant' ? 'expand' : 'up'} />
      </Pressable>
      <View {...grip.panHandlers} accessible accessibilityRole="adjustable" accessibilityLabel="توزيع مساحة الترجمة والمساعد"
        accessibilityValue={{ min: 20, max: 80, now: Math.round(Math.max(0.2, Math.min(0.8, ratio)) * 100) }}
        accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
        onAccessibilityAction={({ nativeEvent }) => {
          if (nativeEvent.actionName === 'increment') saveRatio(ratio + 0.1);
          else if (nativeEvent.actionName === 'decrement') saveRatio(ratio - 0.1);
        }} style={styles.grip}>
        <View pointerEvents="none" style={styles.gripMark} />
      </View>
      <Pressable accessibilityRole="button" accessibilityLabel={expanded === 'transcript' ? 'استعادة توزيع المساحات' : 'توسيع مساحة الترجمة'}
        onPress={() => setExpanded(expanded === 'transcript' ? null : 'transcript')} style={styles.expand}>
        <ConversationIcon name={expanded === 'transcript' ? 'expand' : 'down'} />
      </Pressable>
    </View>
    <View style={styles.lower}>{assistant}</View>
  </View>;
}

const styles = StyleSheet.create({
  chevronBox: { width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  chevron: { width: 8, height: 8, borderRightWidth: 1.8, borderBottomWidth: 1.8 },
  linkIcon: { width: 19, height: 9, transform: [{ rotate: '-42deg' }] },
  linkRing: { position: 'absolute', width: 11, height: 8, borderWidth: 1.5, borderRadius: 5 },
  micIcon: { width: 22, height: 26, alignItems: 'center' },
  micHead: { width: 10, height: 17, borderWidth: 2, borderRadius: 5 },
  micBracket: { position: 'absolute', top: 8, width: 18, height: 14, borderWidth: 2, borderTopWidth: 0, borderBottomLeftRadius: 9, borderBottomRightRadius: 9 },
  micStem: { width: 2, height: 5, position: 'absolute', bottom: 0 },
  stop: { height: 15, width: 15, borderRadius: 3 },
  reset: { height: 11, width: 13, borderWidth: 1.5, borderRadius: 2 },
  latest: { position: 'absolute', right: 7, bottom: 4, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: '#424242' },
  micDock: { height: 60, flexShrink: 0, alignItems: 'center', justifyContent: 'center' },
  mic: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: amber },
  micActive: { backgroundColor: '#E97868' },
  micStarting: { opacity: 0.65 },
  recordingDot: { position: 'absolute', top: 4, alignSelf: 'center', marginLeft: 49, width: 9, height: 9, borderRadius: 5, borderWidth: 1, borderColor: '#303030', backgroundColor: '#FF9A85' },
  split: { flex: 1, minHeight: 0 },
  upper: { flexShrink: 0, minHeight: 0, overflow: 'hidden' },
  lower: { flex: 1, minHeight: 0, overflow: 'hidden' },
  separator: { height: handleHeight, flexShrink: 0, flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 5 },
  separatorLine: { position: 'absolute', left: 0, right: 0, height: StyleSheet.hairlineWidth, backgroundColor: '#525252' },
  expand: { width: 37, height: 36, alignItems: 'center', justifyContent: 'center', backgroundColor: '#303030' },
  grip: { width: 72, height: handleHeight, alignItems: 'center', justifyContent: 'center', backgroundColor: '#303030' },
  gripMark: { width: 37, height: 4, borderRadius: 2, backgroundColor: '#9B9485' },
});
