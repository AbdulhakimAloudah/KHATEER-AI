import { setStringAsync } from 'expo-clipboard';
import * as Speech from 'expo-speech';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, AppState, FlatList, Image, KeyboardAvoidingView, PanResponder, Platform,
  Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import { ConversationIcon, LatestButton } from './assistantControls';
import { assistantRequest, ensureSupabaseSession, streamInterpretation } from './cloud';
import {
  directAssistantId, directProfile, languageName, readDirectDirection, restoreDirectTurn, saveDirectDirection,
  serializeDirectTurn, type DirectTurn, type LiveDirection,
} from './directTranslation';
import { dictationLimitMs } from './dictationAudio';
import { openQuestionTranscription } from './questionTranscription';
import { useQwenSpeech } from './qwenSpeech';
import { stageDirect, syncDirect } from './directPersistence';
import type { KhateerMessage, KhateerSegment, KhateerSession } from './repository';

export type DirectConversation = { session: KhateerSession; segments: KhateerSegment[]; messages: KhateerMessage[] };
type Props = {
  initial: DirectConversation | null;
  engine: 'phone' | 'qwen' | 'qwen-live';
  owner: string | undefined;
  newId: () => string;
  canSave: (id: string) => boolean;
  onSaved: (session: KhateerSession) => void;
  onBack: () => void;
};
type TurnCapture = {
  id: string; direction: LiveDirection; finals: string[]; released: boolean;
  started: boolean; ended?: boolean; engine: 'phone' | 'qwen'; timer?: ReturnType<typeof setTimeout>;
};
type Dictation = { transcription: ReturnType<typeof openQuestionTranscription>; timer?: ReturnType<typeof setTimeout> };
const gold = '#ffbd59';
const white = '#faf7f2';
const dark = '#323232';
const swap = ({ source, target }: LiveDirection): LiveDirection => ({ source: target, target: source });
const errorText = (error: unknown) => error instanceof Error ? error.message : 'تعذّر الاتصال. حاول مجددًا.';

const Bubble = memo(function Bubble({ turn, onPlay, onRetry }: {
  turn: DirectTurn; onPlay: (turn: DirectTurn) => void; onRetry: (turn: DirectTurn) => void;
}) {
  return <View style={[styles.turn, turn.source === 'ar-SA' ? styles.rightTurn : styles.leftTurn]}>
    <Text selectable style={[styles.source, turn.source === 'ar-SA' ? styles.rtl : styles.ltr]}>{turn.text}</Text>
    {!!turn.translation && <>
      <View style={styles.line} />
      <Text selectable style={[styles.translation, turn.target === 'ar-SA' ? styles.rtl : styles.ltr]}>{turn.translation}</Text>
      <View style={styles.actions}>
        <Pressable accessibilityRole="button" accessibilityLabel="نسخ الترجمة" hitSlop={5}
          onPress={() => void setStringAsync(turn.translation)}><Text style={styles.symbol}>▤</Text></Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="سماع الترجمة" hitSlop={5}
          onPress={() => onPlay(turn)}><Text style={styles.symbol}>◖))</Text></Pressable>
      </View>
    </>}
    {turn.failed && <Pressable onPress={() => onRetry(turn)}><Text style={styles.symbol}>إعادة الترجمة</Text></Pressable>}
  </View>;
});

export function DirectTranslationScreen({ initial, engine, owner, newId, canSave, onSaved, onBack }: Props) {
  const qwen = useQwenSpeech();
  const { width } = useWindowDimensions();
  const [direction, setDirection] = useState(readDirectDirection);
  const [turns, setTurns] = useState(() => initial?.segments.map((item) => restoreDirectTurn(item, {
    source: initial.session.source_language === 'zh-CN' ? 'zh-CN' : 'ar-SA',
    target: initial.session.source_language === 'zh-CN' ? 'ar-SA' : 'zh-CN',
  })) ?? []);
  const [chat, setChat] = useState<KhateerMessage[]>(initial?.messages ?? []);
  const [draft, setDraft] = useState('');
  const [captureState, setCaptureState] = useState<'idle' | 'starting' | 'recording' | 'finishing'>('idle');
  const [error, setError] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [lubOpen, setLubOpen] = useState(false);
  const [right, setRight] = useState(true);
  const [question, setQuestion] = useState('');
  const [dictationState, setDictationState] = useState<'idle' | 'recording' | 'waiting'>('idle');
  const [asking, setAsking] = useState(false);
  const active = useRef<TurnCapture | null>(null);
  const dictation = useRef<Dictation | null>(null);
  const pendingDictation = useRef<Dictation | null>(null);
  const mounted = useRef(true);
  const request = useRef<AbortController | null>(null);
  const failedQuestion = useRef<KhateerMessage | null>(null);
  const translations = useRef(new Map<string, AbortController>());
  const session = useRef(initial?.session ?? null);
  const sessionExists = useRef(!!initial);
  const localChanges = useRef<{ segments: KhateerSegment[]; messages: KhateerMessage[] }>({ segments: [], messages: [] });
  const initialDirection = useRef(direction);
  const speechRevision = useRef(0);
  const playing = useRef(false);
  const list = useRef<FlatList<DirectTurn>>(null);
  const atLatest = useRef(true);
  const [showLatest, setShowLatest] = useState(false);
  const slide = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;
  const foreground = useRef(AppState.currentState === 'active');

  function showError(message: string) {
    if (mounted.current) setError(message);
  }

  async function stopPlaying() {
    speechRevision.current++;
    if (!playing.current) return;
    playing.current = false;
    await Speech.stop();
  }

  async function play(turn: DirectTurn) {
    if (!turn.translation || active.current || dictation.current || !mounted.current || !foreground.current) return;
    try {
      const stopping = stopPlaying();
      const revision = speechRevision.current;
      await stopping;
      const voices = await Speech.getAvailableVoicesAsync();
      if (!mounted.current || speechRevision.current !== revision || active.current || dictation.current) return;
      const locale = turn.target.toLowerCase();
      const language = locale.split('-')[0];
      const voice = voices.find((item) => item.language.toLowerCase() === locale)
        ?? voices.find((item) => item.language.toLowerCase().split('-')[0] === language);
      if (!voice) {
        showError('تحقق من توفر صوت ' + languageName(turn.target) + ' في إعدادات الهاتف.');
        return;
      }
      const limit = Speech.maxSpeechInputLength;
      playing.current = true;
      for (let offset = 0; offset < turn.translation.length; offset += limit) {
        Speech.speak(turn.translation.slice(offset, offset + limit), {
          language: Platform.OS === 'android' ? language : turn.target,
          voice: voice.identifier,
          onDone: () => {
            if (speechRevision.current === revision && offset + limit >= turn.translation.length) playing.current = false;
          },
          onError: () => {
            if (speechRevision.current !== revision) return;
            void stopPlaying().catch(() => {});
            showError('تعذّر تشغيل صوت الترجمة.');
          },
        });
      }
    } catch { showError('تعذّر تشغيل صوت الترجمة.'); }
  }

  async function sync() {
    try {
      const now = new Date().toISOString();
      if (!session.current) {
        if (!localChanges.current.segments.length && !localChanges.current.messages.length) return;
        const account = owner ?? (await ensureSupabaseSession())?.user.id;
        if (!account) throw new Error('لم تُستعد جلسة الدخول.');
        const { source, target } = initialDirection.current;
        session.current ??= {
          id: newId(), owner_id: account, title: 'ترجمة مباشرة', assistant_id: directAssistantId,
          context: '', source_language: source, target_language: target, focus: [], summary: '',
          created_at: now, updated_at: now,
        };
      }
      if (!canSave(session.current.id)) return;
      const pending = localChanges.current;
      if (pending.segments.length || pending.messages.length) {
        const saved = { ...session.current, updated_at: now };
        stageDirect(saved, !sessionExists.current, pending.segments, pending.messages);
        localChanges.current = { segments: [], messages: [] };
        onSaved(saved);
      }
      await syncDirect(session.current.id);
      sessionExists.current = true;
      if (mounted.current) setStorageError(false);
    } catch { if (mounted.current) setStorageError(true); }
  }

  function persist(segments: KhateerSegment[], messages: KhateerMessage[] = []) {
    localChanges.current.segments.push(...segments);
    localChanges.current.messages.push(...messages);
    void sync();
  }

  async function translate(turn: DirectTurn) {
    if (translations.current.has(turn.id)) return;
    const controller = new AbortController();
    translations.current.set(turn.id, controller);
    setTurns((items) => items.map((item) => item.id === turn.id ? { ...item, failed: false } : item));
    try {
      const result = await streamInterpretation({
        text: turn.text, transcript: '', context: '', assistant: directProfile,
        sourceLanguage: languageName(turn.source), targetLanguage: languageName(turn.target),
        focus: [], translationOnly: true,
      }, () => {}, controller.signal);
      if (controller.signal.aborted) return;
      if (!result.translation.trim()) throw new Error('وصلت ترجمة فارغة.');
      const translated = { ...turn, translation: result.translation, failed: false };
      persist([serializeDirectTurn(translated)]);
      if (mounted.current) {
        setTurns((items) => items.map((item) => item.id === turn.id ? translated : item));
        void play(translated);
      }
    } catch (failure) {
      if (!controller.signal.aborted) showError(errorText(failure));
      if (mounted.current) setTurns((items) => items.map((item) => item.id === turn.id ? { ...item, failed: true } : item));
    } finally { translations.current.delete(turn.id); }
  }

  function complete(capture: TurnCapture, failure?: string) {
    if (active.current !== capture) return;
    active.current = null;
    clearTimeout(capture.timer);
    if (!mounted.current) return;
    setCaptureState('idle');
    setDraft('');
    if (failure) showError(failure);
    const text = capture.finals.join(' ').trim();
    if (!capture.released || !text) return;
    const turn = { ...capture.direction, id: capture.id, text, translation: '', createdAt: new Date().toISOString() };
    setTurns((items) => [...items, turn]);
    if (!session.current) initialDirection.current = capture.direction;
    persist([serializeDirectTurn(turn)]);
    void translate(turn);
  }

  function receiveFinal(capture: TurnCapture, text: string) {
    if (active.current !== capture || !text.trim()) return;
    capture.finals.push(text.trim());
    setDraft(capture.finals.join(' '));
  }

  function recognitionEnded(take: TurnCapture, failure?: string) {
    if (active.current !== take) return;
    if (take.released || !take.started) complete(take, failure);
    else {
      take.ended = true;
      setCaptureState('starting');
      if (failure) showError(failure);
    }
  }

  function release() {
    const take = active.current;
    if (!take || take.released) return;
    take.released = true;
    if (take.ended) { complete(take); return; }
    if (!take.started) {
      if (take.engine === 'qwen') qwen.cancel(true);
      complete(take);
      return;
    }
    setCaptureState('finishing');
    if (take.engine === 'qwen') qwen.stop();
    else ExpoSpeechRecognitionModule.stop();
    if (active.current !== take) return;
    take.timer = setTimeout(() => {
      if (take.engine === 'qwen') qwen.cancel(true);
      else ExpoSpeechRecognitionModule.abort();
      complete(take, 'انتهت مهلة انتظار النص النهائي.');
    }, 16000);
  }

  async function start() {
    if (active.current || dictation.current || pendingDictation.current) return;
    const take: TurnCapture = {
      id: newId(), direction, finals: [], released: false, started: false, engine: engine === 'phone' ? 'phone' : 'qwen',
    };
    active.current = take;
    setError('');
    setCaptureState('starting');
    try {
      await stopPlaying();
      if (active.current !== take) return;
      if (take.engine === 'qwen') {
        await qwen.start({ type: 'asr', language: take.direction.source }, {
          onStart: () => {
            if (active.current !== take) return;
            take.started = true;
            if (!take.released) setCaptureState('recording');
          },
          onPartial: (text) => { if (active.current === take) setDraft([...take.finals, text].join(' ')); },
          onFinal: (text) => receiveFinal(take, text),
          onEnd: (failure) => recognitionEnded(take, failure),
        });
      } else {
        const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
        if (active.current !== take) return;
        if (!permission.granted) throw new Error('امنح التطبيق إذن استخدام الميكروفون.');
        take.started = true;
        ExpoSpeechRecognitionModule.start({
          lang: take.direction.source, interimResults: true, continuous: true, maxAlternatives: 1, requiresOnDeviceRecognition: false,
        });
      }
    } catch (failure) { complete(take, errorText(failure)); }
  }

  useSpeechRecognitionEvent('start', () => {
    if (active.current?.engine === 'phone' && !active.current.released) setCaptureState('recording');
  });
  useSpeechRecognitionEvent('result', (event) => {
    const take = active.current;
    if (take?.engine !== 'phone') return;
    const text = event.results[0]?.transcript ?? '';
    if (event.isFinal) receiveFinal(take, text);
    else setDraft([...take.finals, text].join(' '));
  });
  useSpeechRecognitionEvent('end', () => {
    const take = active.current;
    if (take?.engine === 'phone') recognitionEnded(take);
  });
  useSpeechRecognitionEvent('error', ({ error: code, message }) => {
    const take = active.current;
    if (take?.engine === 'phone' && code !== 'aborted') recognitionEnded(take, message || 'تعذّر التعرف على الكلام.');
  });

  function cancelDictation() {
    const current = dictation.current;
    const pending = pendingDictation.current;
    dictation.current = pendingDictation.current = null;
    clearTimeout(current?.timer);
    qwen.finishDictation(true);
    current?.transcription.cancel();
    pending?.transcription.cancel();
    if (mounted.current) setDictationState('idle');
  }

  function confirmDictation() {
    const take = dictation.current;
    if (!take) return;
    dictation.current = null;
    clearTimeout(take.timer);
    const audible = qwen.finishDictation();
    if (!audible) {
      take.transcription.cancel();
      setDictationState('idle');
      showError('لم يُلتقط كلام واضح.');
      return;
    }
    pendingDictation.current = take;
    setDictationState('waiting');
    take.transcription.finish();
  }

  async function startDictation() {
    if (active.current || dictation.current || pendingDictation.current) return;
    const take = { transcription: openQuestionTranscription(), timer: undefined } as Dictation;
    dictation.current = take;
    setError('');
    setDictationState('recording');
    void take.transcription.result.then((text) => {
      if (pendingDictation.current !== take) return;
      pendingDictation.current = null;
      setQuestion((previous) => previous.trim() ? previous.trim() + ' ' + text : text);
      setDictationState('idle');
    }, (failure) => {
      if (dictation.current !== take && pendingDictation.current !== take) return;
      cancelDictation();
      showError(errorText(failure));
    });
    try {
      await stopPlaying();
      if (dictation.current !== take) return;
      await qwen.startDictation(() => {}, take.transcription.append);
      if (dictation.current === take) take.timer = setTimeout(confirmDictation, dictationLimitMs);
    } catch (failure) {
      if (dictation.current !== take) return;
      cancelDictation();
      showError(errorText(failure));
    }
  }

  async function ask() {
    const text = question.trim();
    if (!text || request.current || dictation.current || pendingDictation.current) return;
    const controller = new AbortController();
    request.current = controller;
    const previous = failedQuestion.current;
    const sent: KhateerMessage = previous?.content === text ? previous : {
      id: newId(), content: text, role: 'user', created_at: new Date().toISOString(),
    };
    const history = [...chat.filter(({ id }) => id !== sent.id), sent];
    if (sent !== previous) {
      setChat(history);
      persist([], [sent]);
    }
    failedQuestion.current = sent;
    setAsking(true);
    setError('');
    try {
      const transcript = turns.map((turn) => [
        languageName(turn.source) + ' → ' + languageName(turn.target), turn.text, turn.translation,
      ].join('\n')).join('\n\n').slice(-20000);
      const answer = await assistantRequest({
        mode: 'question', question: text, transcript: transcript || 'المحادثة الحالية فارغة.',
        assistant: directProfile, history,
      }, controller.signal);
      if (controller.signal.aborted) return;
      const reply: KhateerMessage = {
        id: newId(), content: answer, role: 'assistant', created_at: new Date().toISOString(),
        assistant_meta: { reply_to: sent.id },
      };
      failedQuestion.current = null;
      setChat((items) => [...items, reply]);
      setQuestion('');
      persist([], [reply]);
    } catch (failure) { if (!controller.signal.aborted) showError(errorText(failure)); }
    finally {
      if (request.current === controller) request.current = null;
      if (mounted.current) setAsking(false);
    }
  }

  function interrupt() {
    const take = active.current;
    active.current = null;
    clearTimeout(take?.timer);
    if (take?.engine === 'phone') ExpoSpeechRecognitionModule.abort();
    qwen.cancel(true);
    cancelDictation();
    void stopPlaying().catch(() => {});
    if (mounted.current) {
      setCaptureState('idle');
      setDraft('');
    }
  }

  useEffect(() => {
    mounted.current = true;
    const listener = AppState.addEventListener('change', (state) => {
      foreground.current = state === 'active';
      if (state === 'background') interrupt();
    });
    return () => {
      mounted.current = false;
      listener.remove();
      interrupt();
      request.current?.abort();
      for (const controller of translations.current.values()) controller.abort();
    };
  }, []);

  useEffect(() => {
    if (foreground.current) {
      const gesture = Animated.sequence([
        Animated.timing(pulse, { toValue: asking ? -4 : -2, duration: asking ? 330 : 2000, useNativeDriver: true, isInteraction: false }),
        Animated.timing(pulse, { toValue: 0, duration: asking ? 330 : 2000, useNativeDriver: true, isInteraction: false }),
      ]);
      const animation = asking ? Animated.loop(gesture) : gesture;
      animation.start();
      const activity = AppState.addEventListener('change', (state) => {
        if (state !== 'active') animation.stop();
        else animation.start();
      });
      return () => { animation.stop(); activity.remove(); pulse.setValue(0); };
    }
  }, [asking, pulse]);

  const pan = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_event, { dx, dy }) => Math.abs(dx) > 8 && Math.abs(dx) > Math.abs(dy),
    onPanResponderMove: (_event, { dx }) => slide.setValue(right ? Math.min(0, Math.max(dx, 104 - width)) : Math.max(0, Math.min(dx, width - 104))),
    onPanResponderRelease: (_event, { dx }) => {
      if (Math.abs(dx) > 36) setRight(dx > 0);
      slide.setValue(0);
    },
    onPanResponderTerminate: () => slide.setValue(0),
  }), [right, slide, width]);

  function changeDirection() {
    if (active.current) return;
    const pair = swap(direction);
    setDirection(pair);
    saveDirectDirection(pair);
  }

  const [languageMenu, setLanguageMenu] = useState<'source' | 'target' | null>(null);
  const rowActions = useRef({ play, translate });
  rowActions.current = { play, translate };
  const playRow = useCallback((turn: DirectTurn) => { void rowActions.current.play(turn); }, []);
  const retryRow = useCallback((turn: DirectTurn) => { void rowActions.current.translate(turn); }, []);
  const renderTurn = useCallback(({ item }: { item: DirectTurn }) => (
    <Bubble turn={item} onPlay={playRow} onRetry={retryRow} />
  ), [playRow, retryRow]);
  const latestReply = [...chat].reverse().find(({ role }) => role === 'assistant');
  const moveToLatest = () => list.current?.scrollToEnd({ animated: false });
  const captureBusy = captureState !== 'idle';
  const activeDraft = active.current;
  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <View style={styles.header}>
      <Pressable accessibilityRole="button" accessibilityLabel="رجوع" style={styles.back} onPress={onBack}><Text style={styles.headerText}>‹</Text></Pressable>
      <View style={styles.languages}>
        <Pressable disabled={captureBusy} onPress={() => setLanguageMenu('target')}><Text style={styles.headerText}>{languageName(direction.target)} ⌄</Text></Pressable>
        <Pressable accessibilityLabel="تبديل اتجاه الترجمة" disabled={captureBusy} onPress={changeDirection}><Text style={styles.headerText}>←</Text></Pressable>
        <Pressable disabled={captureBusy} onPress={() => setLanguageMenu('source')}><Text style={styles.headerText}>{languageName(direction.source)} ⌄</Text></Pressable>
      </View>
    </View>
    {languageMenu && <View style={styles.languageMenu}>{(['ar-SA', 'zh-CN'] as const).map((locale) =>
      <Pressable key={locale} style={styles.control} onPress={() => {
        if (locale !== direction[languageMenu]) changeDirection();
        setLanguageMenu(null);
      }}><Text style={styles.headerText}>{languageName(locale)}</Text></Pressable>)}</View>}
    <FlatList ref={list} data={turns} renderItem={renderTurn}
      keyExtractor={({ id }) => id} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.list}
      onScroll={({ nativeEvent: event }) => {
        const latest = event.contentSize.height - event.layoutMeasurement.height - event.contentOffset.y < 56;
        atLatest.current = latest;
        setShowLatest(!latest);
      }} scrollEventThrottle={50}
      onContentSizeChange={() => { if (atLatest.current) moveToLatest(); }}
      ListFooterComponent={draft && activeDraft ? <Bubble turn={{
        ...activeDraft.direction, id: activeDraft.id, text: draft, translation: '', createdAt: '',
      }} onPlay={play} onRetry={translate} /> : undefined} />
    <LatestButton visible={showLatest} label="أحدث ترجمة" onPress={() => { atLatest.current = true; moveToLatest(); }} />
    {!!error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    {storageError && <Pressable onPress={sync}><Text style={styles.error}>تعذّر حفظ المحادثة. أعد المحاولة</Text></Pressable>}
    <View pointerEvents="box-none" style={styles.floatLayer}>
      <View pointerEvents="box-none" style={[styles.lubRow, !right && styles.lubLeft]}>
        {lubOpen && <View style={styles.dialog}>
          <View style={[styles.tail, right ? styles.tailRight : styles.tailLeft]} />
          <Pressable accessibilityLabel="إغلاق لُب" onPress={() => { cancelDictation(); setLubOpen(false); }} style={styles.close}><Text style={styles.white}>×</Text></Pressable>
          {asking ? <ActivityIndicator color={gold} /> : !!latestReply && <ScrollView style={styles.reply}><Text selectable style={[styles.white, styles.rtl]}>{latestReply.content}</Text></ScrollView>}
          <View style={styles.composer}>
            <Pressable accessibilityLabel="إرسال سؤال إلى لُب" disabled={asking || dictationState !== 'idle' || !question.trim()} onPress={() => void ask()} style={styles.control}><ConversationIcon name="send" /></Pressable>
            <TextInput accessibilityLabel="سؤال لُب" placeholder="اكتب سؤالك" placeholderTextColor="#dedede" value={question} onChangeText={setQuestion}
              editable={dictationState === 'idle' && !asking} multiline style={styles.input} />
            <Pressable accessibilityLabel={dictationState === 'recording' ? 'تأكيد الإملاء' : 'إملاء سؤال لُب'}
              disabled={captureBusy || asking || dictationState === 'waiting'}
              onPress={dictationState === 'recording' ? confirmDictation : () => void startDictation()} style={styles.smallMic}>
              {dictationState === 'recording' ? <Text style={styles.dark}>✓</Text> : <ConversationIcon name="mic" color={dark} />}
            </Pressable>
          </View>
        </View>}
        <Animated.View {...pan.panHandlers} style={{ transform: [{ translateX: slide }, { translateY: pulse }] }}>
          <Pressable accessibilityRole="button" accessibilityLabel="لُب" onPress={() => {
            if (lubOpen) cancelDictation();
            setLubOpen(!lubOpen);
          }} style={({ pressed }) => [styles.avatar, pressed && { opacity: 0.72 }]}>
            {lubOpen && !asking && !!latestReply && <Text style={styles.stars}>✦✧</Text>}
            <Image resizeMode="contain" source={require('../assets/lub.png')} style={styles.avatarImage} />
          </Pressable>
        </Animated.View>
      </View>
    </View>
    <View style={styles.micDock}>
      <Pressable accessibilityRole="button" accessibilityLabel="اضغط باستمرار للترجمة"
        disabled={dictationState !== 'idle' || captureState === 'finishing'}
        onPressIn={() => void start()} onPressOut={release}
        style={({ pressed }) => [styles.mic, pressed && { opacity: 0.75 }, captureState === 'recording' && styles.recording]}>
        {captureState === 'finishing' ? <ActivityIndicator color={dark} /> : <ConversationIcon name="mic" color={dark} />}
      </Pressable>
    </View>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: dark },
  header: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 22, paddingVertical: 18 },
  back: { borderRadius: 22, backgroundColor: '#777', width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  languages: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly' },
  headerText: { color: white, fontFamily: 'Cairo_700Bold', fontSize: 17 },
  languageMenu: { flexDirection: 'row', justifyContent: 'space-evenly', backgroundColor: '#4d4949' },
  list: { paddingTop: 20, paddingHorizontal: 22, paddingBottom: 110 },
  turn: { backgroundColor: '#574f4f', borderRadius: 19, paddingHorizontal: 12, paddingVertical: 7, minWidth: 126,
    maxWidth: '100%', marginBottom: 12 },
  rightTurn: { alignSelf: 'flex-end' }, leftTurn: { alignSelf: 'flex-start' },
  source: { color: gold, fontFamily: 'Cairo_600SemiBold', fontSize: 19 },
  translation: { color: white, fontFamily: 'Cairo_600SemiBold', fontSize: 19 },
  rtl: { writingDirection: 'rtl', textAlign: 'right' }, ltr: { writingDirection: 'ltr', textAlign: 'left' },
  line: { height: StyleSheet.hairlineWidth, backgroundColor: '#a19895', marginVertical: 4 },
  actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: 13, marginTop: 4 },
  symbol: { color: gold, fontSize: 16 },
  micDock: { alignItems: 'center', paddingBottom: 24, paddingTop: 5 },
  mic: { width: 56, height: 56, borderRadius: 28, backgroundColor: gold, alignItems: 'center', justifyContent: 'center' },
  recording: { backgroundColor: '#f28269' }, error: { color: gold, textAlign: 'center', marginHorizontal: 18 },
  floatLayer: { position: 'absolute', bottom: 93, left: 20, right: 20 },
  lubRow: { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'flex-end', gap: 5 },
  lubLeft: { flexDirection: 'row-reverse' },
  avatar: { height: 68, width: 72 }, avatarImage: { width: '100%', height: '100%' },
  stars: { position: 'absolute', zIndex: 1, color: gold, right: -2, top: -4 },
  dialog: { flexShrink: 1, minWidth: 130, maxWidth: 300, marginBottom: 45,
    borderRadius: 10, borderWidth: 1, borderColor: '#bababa', backgroundColor: '#777', padding: 6 },
  tail: { position: 'absolute', width: 9, height: 9, transform: [{ rotate: '45deg' }], bottom: -5, backgroundColor: '#777',
    borderBottomWidth: 1, borderRightWidth: 1, borderColor: '#bababa' },
  tailRight: { right: 6 }, tailLeft: { left: 6 },
  close: { alignSelf: 'flex-start', paddingHorizontal: 5 },
  white: { color: white, fontFamily: 'Cairo_600SemiBold' },
  reply: { maxHeight: 145, paddingHorizontal: 3, marginBottom: 4 },
  composer: { flexDirection: 'row', alignItems: 'center' },
  control: { padding: 7 }, smallMic: { backgroundColor: gold, borderRadius: 17, minWidth: 32, height: 32,
    alignItems: 'center', justifyContent: 'center' },
  input: { minWidth: 75, maxHeight: 70, flex: 1, color: white, textAlign: 'right', paddingHorizontal: 5 },
  dark: { color: dark },
});
