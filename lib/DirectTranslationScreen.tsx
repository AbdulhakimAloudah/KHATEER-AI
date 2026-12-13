import { setStringAsync } from 'expo-clipboard';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Animated, FlatList, Image, PanResponder, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { ConversationIcon, LatestButton } from './assistantControls';
import { ensureSupabaseSession } from './cloud';
import { stageDirect, syncDirect } from './directPersistence';
import {
  directAssistantId, languageName, readDirectDirection, restoreDirectTurn, saveDirectDirection,
  serializeDirectTurn, type DirectTurn, type LiveDirection,
} from './directTranslation';
import type { LiveUtterance } from './qwenLiveTranslation';
import type { useQwenSpeech } from './qwenSpeech';
import { updateSession } from './repository';
import type { KhateerMessage, KhateerSegment, KhateerSession } from './repository';
import { useDirectAudio } from './useDirectAudio';

export type DirectConversation = { session: KhateerSession; segments: KhateerSegment[]; messages: KhateerMessage[] };
export type OpenDirectAssistant = {
  session: KhateerSession | null;
  segments: KhateerSegment[];
  ensureSession: () => Promise<KhateerSession>;
};
type Props = {
  initial: DirectConversation | null;
  qwen: ReturnType<typeof useQwenSpeech>;
  owner: string | undefined;
  newId: () => string;
  canSave: (id: string) => boolean;
  onSaved: (session: KhateerSession) => void;
  onAssistant: (input: OpenDirectAssistant) => void;
  onBack: () => void;
};
type Capture = {
  direction: LiveDirection;
  stopping: boolean;
  order: Map<string, string>;
  afterStop?: () => void;
};
const gold = '#ffbd59';
const white = '#faf7f2';
const dark = '#323232';
const errorText = (error: unknown) => error instanceof Error ? error.message : 'تعذّر الاتصال. حاول مجددًا.';

const Bubble = memo(function Bubble({ turn, draft = false, hint = false, canReplay, playing, replay }: {
  turn: DirectTurn; draft?: boolean; hint?: boolean; canReplay?: boolean; playing?: boolean; replay?: (id: string) => void;
}) {
  return <View style={[styles.turn, turn.target === 'zh-CN' ? styles.rightTurn : styles.leftTurn]}>
    <Text selectable={!hint} style={[styles.source, (turn.sourceAutomatic ? /\p{Script=Arabic}/u.test(turn.text) : turn.source === 'ar-SA') ? styles.rtl : styles.ltr]}>{turn.text}</Text>
    {!!turn.translation && <>
      <View style={styles.line} />
      <Text selectable={!hint} style={[styles.translation, turn.target === 'ar-SA' ? styles.rtl : styles.ltr]}>{turn.translation}</Text>
      {!draft && !hint && <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel="نسخ الترجمة" hitSlop={5}
          onPress={() => void setStringAsync(turn.translation)}><Text style={styles.symbol}>▤</Text></Pressable>
        <Pressable accessibilityRole="button" hitSlop={8} disabled={!canReplay}
          accessibilityLabel={playing ? 'إيقاف صوت الترجمة' : canReplay ? 'إعادة سماع الترجمة' : 'صوت الترجمة غير متاح'}
          onPress={() => replay?.(turn.id)}>
          <Text style={[styles.symbol, !canReplay && styles.unavailable]}>{playing ? '■' : '◖))'}</Text>
        </Pressable>
      </View>}
    </>}
  </View>;
});

const directionOf = (session: KhateerSession): LiveDirection => session.source_language === 'zh-CN'
  ? { source: 'zh-CN', target: 'ar-SA' } : { source: 'ar-SA', target: 'zh-CN' };

export function DirectTranslationScreen({ initial, qwen, owner, newId, canSave, onSaved, onAssistant, onBack }: Props) {
  const { width } = useWindowDimensions();
  const [direction, setDirection] = useState(() => initial ? directionOf(initial.session) : readDirectDirection());
  const [turns, setTurns] = useState(() => initial?.segments.map((segment) => restoreDirectTurn(segment, directionOf(initial.session))) ?? []);
  const [drafts, setDrafts] = useState<DirectTurn[]>([]);
  const [phase, setPhase] = useState<'idle' | 'starting' | 'recording' | 'finishing'>('idle');
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [right, setRight] = useState(true);
  const [languageMenu, setLanguageMenu] = useState(false);
  const [showLatest, setShowLatest] = useState(false);
  const audio = useDirectAudio();
  const active = useRef<Capture | null>(null);
  const mounted = useRef(true);
  const session = useRef(initial?.session ?? null);
  const confirmed = useRef(!!initial);
  const localChanges = useRef<KhateerSegment[]>([]);
  const savedTurns = useRef(turns);
  const lastTime = useRef(0);
  const list = useRef<FlatList<DirectTurn>>(null);
  const atLatest = useRef(true);
  const slide = useRef(new Animated.Value(0)).current;

  async function sync(pair: LiveDirection, createForQuestion = false) {
    if (!session.current && (localChanges.current.length || createForQuestion)) {
      const account = owner ?? (await ensureSupabaseSession())?.user.id;
      if (!account) throw new Error('لم تُستعد جلسة الدخول.');
      const now = new Date().toISOString();
      session.current ??= {
        id: newId(), owner_id: account, title: 'ترجمة مباشرة', assistant_id: directAssistantId,
        context: '', source_language: pair.source, target_language: pair.target, focus: [], summary: '',
        created_at: now, updated_at: now,
      };
    }
    const current = session.current;
    if (!current) return null;
    if (!canSave(current.id)) throw new Error('المحادثة غير متاحة.');
    if (localChanges.current.length || (createForQuestion && !confirmed.current)) {
      const saved = { ...current, updated_at: new Date().toISOString() };
      stageDirect(saved, !confirmed.current, localChanges.current, []);
      localChanges.current = [];
      onSaved(saved);
    }
    await syncDirect(current.id);
    confirmed.current = true;
    if (mounted.current) setStorageError(false);
    return current;
  }

  function save(pair: LiveDirection) {
    void sync(pair).catch(() => { if (mounted.current) setStorageError(true); });
  }

  function onUtterance(capture: Capture, result: LiveUtterance, final: boolean) {
    if (!mounted.current || active.current !== capture) return;
    if (!capture.order.has(result.id)) {
      lastTime.current = Math.max(Date.now(), lastTime.current + 1);
      capture.order.set(result.id, new Date(lastTime.current).toISOString());
    }
    const turn: DirectTurn = {
      ...capture.direction, id: result.id, text: result.text.trim(),
      translation: result.translation.trim(), createdAt: capture.order.get(result.id)!, sourceAutomatic: true,
    };
    setDrafts((items) => [...items.filter(({ id }) => id !== turn.id), ...(final ? [] : [turn])]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
    if (!final || !turn.text || savedTurns.current.some(({ id }) => id === turn.id)) return;
    savedTurns.current = [...savedTurns.current, turn].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    setTurns(savedTurns.current);
    localChanges.current.push(serializeDirectTurn(turn));
    save(capture.direction);
  }

  function finish(capture: Capture, failure?: string) {
    if (active.current !== capture) return;
    active.current = null;
    if (!mounted.current) return;
    setPhase('idle');
    setDrafts([]);
    if (failure) setError(failure.replace(' أو اختر محرك الهاتف من الإعدادات', '').replace(' يمكنك استخدام محرك الهاتف مؤقتًا.', ''));
    if (capture.afterStop) capture.afterStop();
    else audio.recordingEnded();
  }

  function start() {
    if (active.current) return;
    setError('');
    setLanguageMenu(false);
    setPhase('starting');
    audio.pauseForRecording();
    const capture: Capture = { direction, stopping: false, order: new Map() };
    active.current = capture;
    void qwen.start({
      type: 'translate', target: direction.target, speakerOffset: 0, newId, finalSourceOnlyOnFlush: true,
      onUtterance: (turn, final) => onUtterance(capture, turn, final),
      onAudio: (turnId, chunks) => {
        if (mounted.current && active.current === capture) audio.add(turnId, chunks);
      },
    }, {
      onStart: () => { if (active.current === capture && !capture.stopping) setPhase('recording'); },
      onPartial: () => {}, onFinal: () => {}, onEnd: (failure) => finish(capture, failure),
    });
  }

  function stop(afterStop?: () => void) {
    const capture = active.current;
    if (!capture) { afterStop?.(); return; }
    if (afterStop) capture.afterStop = afterStop;
    if (capture.stopping) return;
    capture.stopping = true;
    setPhase('finishing');
    qwen.stop();
  }

  function openAssistant() {
    stop(() => onAssistant({
      session: session.current,
      segments: savedTurns.current.map(serializeDirectTurn),
      ensureSession: async () => {
        const current = await sync(direction, true);
        if (!current) throw new Error('تعذّر حفظ محادثة الترجمة.');
        const directions = savedTurns.current.slice(-24).map((turn) =>
          `${turn.id} ${turn.sourceAutomatic ? 'لغة كلام تلقائية' : languageName(turn.source)} ← ${languageName(turn.target)}`);
        if (directions.length) await updateSession(current.id, {
          context: ['اتجاهات الترجمة للرسائل الأحدث بحسب المعرّف. اسم اللغة الأخير هو لغة الترجمة المطلوبة.', ...directions].join('\n'),
        });
        return current;
      },
    }));
  }

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (active.current) qwen.cancel();
    };
  }, []);

  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, { dx, dy }) => Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy),
    onPanResponderMove: (_event, { dx }) => slide.setValue(right ? Math.min(0, Math.max(dx, 104 - width)) : Math.max(0, Math.min(dx, width - 104))),
    onPanResponderRelease: (_event, { dx }) => {
      if (Math.abs(dx) > 36) setRight(dx > 0);
      slide.setValue(0);
    },
    onPanResponderTerminate: () => slide.setValue(0),
  }), [right, slide, width]);

  function selectTarget(target: LiveDirection['target']) {
    if (active.current) return;
    const pair: LiveDirection = { source: target === 'zh-CN' ? 'ar-SA' : 'zh-CN', target };
    setDirection(pair);
    saveDirectDirection(pair);
    setLanguageMenu(false);
  }

  const moveToLatest = useCallback(() => list.current?.scrollToEnd({ animated: false }), []);
  const busy = phase !== 'idle';
  const renderTurn = useCallback(({ item }: { item: DirectTurn }) =>
    <Bubble turn={item} canReplay={!busy && audio.available.has(item.id)}
      playing={audio.playing === item.id} replay={audio.replay} />,
  [busy, audio.available, audio.playing, audio.replay]);
  const hint: DirectTurn = {
    id: 'hint', createdAt: '', source: 'ar-SA', target: 'zh-CN',
    text: 'اضغط على الزر في الأسفل لبدء الترجمة', translation: '点击下方按钮开始翻译',
  };
  return <View style={styles.screen}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="رجوع" style={styles.back}
        onPress={() => stop(onBack)}><Text style={styles.backText}>‹</Text></Pressable>
    </View>
    <View style={styles.languages}>
      <Pressable accessibilityRole="button" accessibilityLabel={'لغة الترجمة ' + languageName(direction.target)}
        disabled={busy} onPress={() => setLanguageMenu(!languageMenu)}>
        <Text style={styles.headerText}>{languageName(direction.target)} ⌄</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="تبديل اتجاه الترجمة" disabled={busy}
        onPress={() => selectTarget(direction.source)}><Text style={styles.arrow}>←</Text></Pressable>
      <View accessible accessibilityLabel="لغة الكلام تلقائية">
        <Text style={styles.headerText}>تلقائي</Text>
      </View>
    </View>
    {languageMenu && <View style={styles.languageMenu}>{(['ar-SA', 'zh-CN'] as const).map((locale) =>
      <Pressable key={locale} style={styles.control} onPress={() => selectTarget(locale)}>
        <Text style={styles.headerText}>{languageName(locale)}</Text>
      </Pressable>)}</View>}
    <FlatList ref={list} data={turns} renderItem={renderTurn} keyExtractor={({ id }) => id}
      contentContainerStyle={styles.list} maintainVisibleContentPosition={showLatest ? { minIndexForVisible: 0 } : undefined}
      onScroll={({ nativeEvent: event }) => {
        const latest = event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y < 56;
        atLatest.current = latest;
        setShowLatest(!latest);
      }} scrollEventThrottle={50}
      onContentSizeChange={() => { if (atLatest.current) moveToLatest(); }}
      ListEmptyComponent={!drafts.length && !busy ? <Bubble turn={hint} hint /> : undefined}
      ListFooterComponent={drafts.length ? <View>{drafts.map((turn) => <Bubble key={turn.id} turn={turn} draft />)}</View> : undefined} />
    <LatestButton visible={showLatest} label="أحدث ترجمة" onPress={() => { atLatest.current = true; moveToLatest(); }} />
    {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    {!error && audio.failed && <Text accessibilityLiveRegion="polite" style={styles.error}>تعذّر تشغيل صوت الترجمة.</Text>}
    {storageError && <Pressable onPress={() => save(direction)}><Text style={styles.error}>تعذّر حفظ المحادثة. أعد المحاولة</Text></Pressable>}
    <View pointerEvents="box-none" style={[styles.floatLayer, !right && styles.lubLeft]}>
      <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: slide }] }}>
        <Pressable accessibilityRole="button" accessibilityLabel="لُب" onPress={openAssistant}
          style={({ pressed }) => [styles.avatar, pressed && { opacity: 0.72 }]}>
          <Text style={styles.stars}>✦✧</Text>
          <Image resizeMode="contain" source={require('../assets/lub.png')} style={styles.avatarImage} />
        </Pressable>
      </Animated.View>
    </View>
    <View style={styles.micDock}>
      <Pressable accessibilityRole="button"
        accessibilityLabel={phase === 'idle' ? 'بدء تسجيل الترجمة' : 'إيقاف تسجيل الترجمة'}
        disabled={phase === 'finishing'} onPress={busy ? () => stop() : start}
        style={({ pressed }) => [styles.mic, pressed && { opacity: 0.75 }]}>
        {phase === 'finishing' ? <ActivityIndicator color={dark} /> : busy ?
          <View style={styles.stop} /> : <ConversationIcon name="mic" color={dark} />}
      </Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: dark },
  header: { marginHorizontal: 28, paddingTop: 17, paddingBottom: 8 },
  back: { borderRadius: 22, backgroundColor: '#777', width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  backText: { color: '#121212', fontSize: 34, lineHeight: 34 },
  languages: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 17, paddingVertical: 10 },
  headerText: { color: white, fontFamily: 'Cairo_700Bold', fontSize: 17 },
  arrow: { color: white, fontSize: 25, fontWeight: '700' },
  languageMenu: { flexDirection: 'row', justifyContent: 'space-evenly', backgroundColor: '#4d4949' },
  list: { paddingTop: 17, paddingHorizontal: 16, paddingBottom: 94 },
  turn: { backgroundColor: '#574f4f', borderRadius: 18, paddingHorizontal: 12, paddingVertical: 10, minWidth: 126,
    maxWidth: '100%', marginBottom: 12 },
  rightTurn: { alignSelf: 'flex-end' }, leftTurn: { alignSelf: 'flex-start' },
  source: { color: white, fontFamily: 'Cairo_600SemiBold', fontSize: 17 },
  translation: { color: gold, fontFamily: 'Cairo_600SemiBold', fontSize: 17 },
  rtl: { writingDirection: 'rtl', textAlign: 'right' }, ltr: { writingDirection: 'ltr', textAlign: 'left' },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: '#a19895', marginVertical: 7 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 13, marginTop: 4 },
  symbol: { color: gold, fontSize: 16 },
  unavailable: { opacity: 0.43 },
  micDock: { alignItems: 'center', paddingBottom: 26, paddingTop: 8 },
  mic: { width: 52, height: 52, borderRadius: 26, backgroundColor: gold, alignItems: 'center', justifyContent: 'center' },
  stop: { width: 17, height: 17, borderRadius: 3, backgroundColor: dark },
  error: { color: gold, textAlign: 'center', marginHorizontal: 18 },
  floatLayer: { position: 'absolute', bottom: 86, left: 24, right: 24, alignItems: 'flex-end' },
  lubLeft: { alignItems: 'flex-start' },
  avatar: { height: 64, width: 68 }, avatarImage: { width: '100%', height: '100%' },
  stars: { position: 'absolute', zIndex: 1, color: gold, right: -2, top: -2 },
  control: { padding: 7 },
});
