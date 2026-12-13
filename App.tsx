import { setStringAsync } from 'expo-clipboard';
import { StatusBar } from 'expo-status-bar';
import { Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold, useFonts } from '@expo-google-fonts/cairo';
import { ExpoSpeechRecognitionModule, useSpeechRecognitionEvent } from 'expo-speech-recognition';
import { Children, type RefObject, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, Animated, AppState, Image, Keyboard, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Switch,
  SafeAreaView, Share, StatusBar as NativeStatusBar, StyleSheet, Text, TextInput, View,
} from 'react-native';
import { askSavedQuestion, assistantRequest, ensureSupabaseSession, streamInterpretation } from './lib/cloud';
import { addAssistant, addMessage, confirmedMissingSessions, createSession, deleteSavedSessions, getAssistant, getSession, listAssistants, listMessages, listSegments, listSessions, updateSession } from './lib/repository';
import type { KhateerAssistant, KhateerMessage, KhateerSegment, KhateerSession, SessionDeletionTarget } from './lib/repository';
import { createAssistantBatches } from './lib/assistantBatches';
import { addCustomFocus, focusLabel, hasFocus, suggestedFocus, toggleFocus, uniqueFocus, withoutFocus } from './lib/sessionFocus';
import { useQwenSpeech } from './lib/qwenSpeech';
import { liveTranslationModel, speakerNumber, withSpeaker, type LiveUtterance } from './lib/qwenLiveTranslation';
import type { AssistantSource } from './lib/assistantTypes';
import { pointKind, sessionHighlights } from './lib/assistantPresentation';
import { answerRowKey, isRepeatedFinal, reviseUtterance, sameTranscriptStructure, type UtteranceDraft } from './lib/assistantRendering';
import { useFollowLatest } from './lib/useFollowLatest';
import { clearDeletedSessions, pendingQuestions, storePendingQuestions } from './lib/sessionPending';
import { ConversationIcon, ConversationSplit, LatestButton, RecordingButton } from './lib/assistantControls';
import { conversationFontOffset, fontOptions, readConversationFont, readPinyin, saveConversationFont, savePinyin, type ConversationFont } from './lib/assistantPreferences';
import { paragraphStarts, type SpeechTiming } from './lib/transcriptParagraphs';
import { chinesePronunciation, hasHanzi, revealSteps } from './lib/transcriptText';
import { openQuestionTranscription } from './lib/questionTranscription';
import { dictationLimitMs } from './lib/dictationAudio';
import { DirectTranslationScreen, type DirectConversation, type OpenDirectAssistant } from './lib/DirectTranslationScreen';
import { directAssistantId, directProfile } from './lib/directTranslation';
import { mergeDirectRows, pendingDirectSessions, readDirectPending, syncDirect, waitForDirectSync } from './lib/directPersistence';

type Screen = 'home' | 'assistants' | 'history' | 'live' | 'lub' | 'assistant' | 'text' | 'newSession' | 'settings' | 'savedData' | 'addAssistant';
type Language = 'ar-SA' | 'zh-CN';
type DictationState = 'idle' | 'starting' | 'recording' | 'ready' | 'transcribing' | 'failed';
type DictationCapture = {
  engine: SpeechEngine | null;
  transcription: ReturnType<typeof openQuestionTranscription>;
  waiting?: Promise<boolean>;
  timer?: ReturnType<typeof setTimeout>;
};
const speechEngines = [
  { value: 'phone', label: 'محرك الهاتف (الافتراضي)' },
  { value: 'qwen', label: 'Alibaba Cloud (Qwen)' },
  { value: 'qwen-live', label: 'Alibaba Cloud (Qwen LiveTranslate 3.8)' },
] as const;
type SpeechEngine = typeof speechEngines[number]['value'];
const speechEngineKey = 'khateer.speechEngine';

const C = { bg: '#323232', card: '#545454', cardAlt: '#484848', pale: '#faf7f2', muted: '#a6a6a6', amber: '#ffbd59', orange: '#ff751f', line: '#615d59', ink: '#302b25', disabled: '#777777' };
const builtIns: KhateerAssistant[] = [
  { id: 'travel', name: 'الخبير السياحي', description: 'خبير بالأماكن السياحية والأسعار والتسوق', duties: 'يساعد في فهم المحادثات السياحية والتخطيط والتنقل والتسوق.', skills: ['السياحة', 'الأسعار', 'التسوق'], builtin: true },
  { id: 'business', name: 'المساعد التجاري', description: 'خبير في التفاوض والشحن والتفاوض', duties: 'يشرح شروط التجارة والتفاوض والأسعار والشحن والمواعيد.', skills: ['التفاوض', 'الشحن', 'الأسعار'], builtin: true },
  { id: 'culture', name: 'المساعد الثقافي', description: 'خبير في الثقافة الصينية والحياة الاجتماعية', duties: 'يشرح العادات والسياق الاجتماعي والثقافي الصيني.', skills: ['الثقافة', 'العادات', 'التواصل'], builtin: true },
];
const languageName = (value: Language) => value === 'ar-SA' ? 'العربية' : 'الصينية';
const uid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
  const random = Math.floor(Math.random() * 16);
  return (char === 'x' ? random : (random & 0x3) | 0x8).toString(16);
});
const formatDate = (value: string) => new Date(value).toLocaleDateString('en-CA');
export default function App() {
  const [fontsLoaded] = useFonts({ Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold });
  const [screen, setScreen] = useState<Screen>('home');
  const [directConversation, setDirectConversation] = useState<DirectConversation | null>(null);
  const lubPage = useRef<OpenDirectAssistant | null>(null);
  const preparingLubQuestion = useRef(false);
  const [accountOwner, setAccountOwner] = useState<string>();
  const [speechEngine, setSpeechEngine] = useState<SpeechEngine>(() =>
    speechEngines.find(({ value }) => value === localStorage.getItem(speechEngineKey))?.value ?? 'phone');
  const [conversationFont, setConversationFont] = useState(readConversationFont);
  const qwen = useQwenSpeech();
  const activeEngine = useRef<SpeechEngine | null>(null);
  const speechScreen = useRef<Screen>('home');
  const [assistants, setAssistants] = useState<KhateerAssistant[]>(builtIns);
  const [sessions, setSessions] = useState<KhateerSession[]>([]);
  const [deleting, setDeleting] = useState<SessionDeletionTarget | null>(null);
  const deletionInFlight = useRef<SessionDeletionTarget | null>(null);
  const creatingSession = useRef(false);
  const catalogRevision = useRef(0);
  const [currentSession, setCurrentSession] = useState<KhateerSession | null>(null);
  const [segments, setSegments] = useState<KhateerSegment[]>([]);
  const [messages, setMessages] = useState<KhateerMessage[]>([]);
  const [assistantChoice, setAssistantChoice] = useState<KhateerAssistant>(builtIns[1]);
  const [sessionTitle, setSessionTitle] = useState('');
  const [sessionContext, setSessionContext] = useState('');
  const [focus, setFocus] = useState<string[]>([]);
  const [sourceLanguage, setSourceLanguage] = useState<Language>('zh-CN');
  const [targetLanguage, setTargetLanguage] = useState<Language>('ar-SA');
  const [listening, setListening] = useState(false);
  const [recognitionStarting, setRecognitionStarting] = useState(false);
  const [showPinyin, setShowPinyin] = useState(readPinyin);
  const [revealId, setRevealId] = useState<string>();
  const speechTimes = useRef(new Map<string, SpeechTiming>());
  const currentSpeechTime = useRef<SpeechTiming | null>(null);
  const [liveDrafts, setLiveDrafts] = useState<LiveUtterance[]>([]);
  const [assistantDraft, setAssistantDraft] = useState<UtteranceDraft | null>(null);
  const assistantDraftRef = useRef<UtteranceDraft | null>(null);
  const [recognitionError, setRecognitionError] = useState('');
  const [busy, setBusy] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [answerDraft, setAnswerDraft] = useState('');
  const [summaryPending, setSummaryPending] = useState(false);
  const [analysisError, setAnalysisError] = useState('');
  const [backendError, setBackendError] = useState('');
  const [question, setQuestion] = useState('');
  const [dictationState, setDictationState] = useState<DictationState>('idle');
  const dictationWave = useRef<((level: number) => void) | null>(null);
  const [dictationError, setDictationError] = useState('');
  const dictation = useRef<DictationCapture | null>(null);
  const phoneStopped = useRef<(() => void) | null>(null);
  const resumeToken = useRef<DictationCapture | null>(null);
  const dictateRequest = useRef<DictationCapture | null>(null);
  const recordedDictation = useRef<DictationCapture | null>(null);
  const [manualText, setManualText] = useState('');
  const [manualTranslation, setManualTranslation] = useState('');
  const liveManualResult = useRef<{ text: string; target: Language; translation: string } | null>(null);
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newDuties, setNewDuties] = useState('');
  const [newSkills, setNewSkills] = useState('');
  const [languagePicker, setLanguagePicker] = useState<null | 'source' | 'target'>(null);
  const sessionRef = useRef<KhateerSession | null>(null);
  const languageRef = useRef<Language>('zh-CN');
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const savedFinalRef = useRef('');
  const currentSegmentsRef = useRef<KhateerSegment[]>([]);
  const currentMessagesRef = useRef<KhateerMessage[]>([]);
  const inFlightQuestions = useRef(new Map<string, string>());
  const inFlightSummaries = useRef(new Set<string>());
  const legacySummaryEligible = useRef<string | null>(null);
  const queuedTranslations = useRef(0);
  const [batches] = useState(() => createAssistantBatches({
    onNumber: (id, ids, number) => {
      if (sessionRef.current?.id !== id) return;
      currentSegmentsRef.current = currentSegmentsRef.current.map((part) =>
        ids.includes(part.id) ? { ...part, batch_number: number } : part);
      setSegments(currentSegmentsRef.current);
    },
    onMemory: (id, memory) => {
      if (sessionRef.current?.id !== id) return;
      const updated = { ...sessionRef.current, assistant_memory: memory };
      sessionRef.current = updated;
      setCurrentSession(updated);
      setAnalysisError('');
    },
    onError: (id, message) => { if (sessionRef.current?.id === id) setAnalysisError(message); },
  }));

  useEffect(() => { languageRef.current = sourceLanguage; }, [sourceLanguage]);
  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const revision = catalogRevision.current;
        const account = await ensureSupabaseSession();
        const owner = account?.user.id;
        if (active) setAccountOwner(owner);
        if (owner) {
          try {
            const missing = await confirmedMissingSessions(owner);
            if (active) {
              for (const id of missing) batches.discard(id);
              clearDeletedSessions(owner, missing);
            }
          } catch {
            // Preserve the journal when the server cannot verify absence.
          }
        }
        const pending = owner ? pendingDirectSessions(owner) : [];
        if (pending.length && active) setSessions((items) => mergeDirectRows(items, pending).reverse());
        const [custom, stored] = await Promise.all([listAssistants(), listSessions()]);
        if (active) {
          setAssistants([...builtIns, ...custom]);
          if (catalogRevision.current === revision) {
            const merged = new Map([...stored, ...pending].map((item) => [item.id, item]));
            setSessions([...merged.values()].filter((item) => !batches.isDiscarded(item.id))
              .sort((a, b) => b.updated_at.localeCompare(a.updated_at)));
          }
        }
      } catch (error) {
        if (active) setBackendError(error instanceof Error ? error.message : 'تعذّر الاتصال بـ Supabase.');
      }
    })();
    return () => { active = false; ExpoSpeechRecognitionModule.abort(); };
  }, []);

  const persistFinalText = (value: string, live?: LiveUtterance) => {
    const text = value.trim();
    if (!text) return;
    const localSession = sessionRef.current;
    if (localSession && batches.isDiscarded(localSession.id)) return;
    const pending = assistantDraftRef.current;
    if (live ? currentSegmentsRef.current.some(({ id }) => id === live.id) : isRepeatedFinal(savedFinalRef.current, text, pending)) return;
    savedFinalRef.current = text;
    assistantDraftRef.current = null;
    const nextSegments = [...currentSegmentsRef.current];
    const segment: KhateerSegment = {
      id: live?.id ?? pending?.id ?? uid(), source_text: text, translation: live?.translation.trim() ?? '',
      explanation: '', created_at: new Date().toISOString(),
    };
    const timing = live?.start ? { start: live.start, end: live.end } : currentSpeechTime.current;
    if (timing) speechTimes.current.set(segment.id, { ...timing, end: timing.end ?? Date.now() });
    currentSpeechTime.current = null;
    nextSegments.push(segment);
    currentSegmentsRef.current = nextSegments;
    setSegments(nextSegments);
    setAssistantDraft(null);
    const profile = getAssistant(localSession?.assistant_id ?? assistantChoice.id, assistants);
    if (localSession) {
      try { batches.capture(localSession.id, segment, profile); }
      catch { setRecognitionError('لم يتمكن التطبيق من حفظ النص على الجهاز.'); }
    }
    if (live) {
      if (localSession) {
        setSessions((items) => items.map((item) => item.id === localSession.id ? { ...item, updated_at: segment.created_at } : item));
      }
      if (live.translation && !live.streamed) setRevealId(live.id);
      return;
    }
    const previousContext = nextSegments.slice(-7, -1).map((item) => `原文: ${item.source_text}\nالعربية: ${item.translation}`).join('\n');
    const from = (localSession?.source_language as Language | undefined) ?? languageRef.current;
    const to = (localSession?.target_language as Language | undefined) ?? (from === 'zh-CN' ? 'ar-SA' : 'zh-CN');
    queuedTranslations.current += 1;
    setBusy(true);
    const updateTranslation = (tr: string, ex: string, complete?: boolean) => {
      if (localSession ? batches.isDiscarded(localSession.id) || sessionRef.current?.id !== localSession.id : Boolean(sessionRef.current)) return;
      const shown = currentSegmentsRef.current.find((item) => item.id === segment.id);
      if (!shown || (shown.translation === tr && shown.explanation === ex)) return;
      if (complete && tr && !shown.translation) setRevealId(segment.id);
      currentSegmentsRef.current = currentSegmentsRef.current.map((item) => item.id === segment.id ? { ...item, translation: tr, explanation: ex } : item);
      setSegments(currentSegmentsRef.current);
    };
    const request = queueRef.current.then(async () => {
      try {
        if (localSession && batches.isDiscarded(localSession.id)) return;
        const result = await streamInterpretation({
          text, transcript: previousContext, context: [localSession?.context, previousContext].filter(Boolean).join('\n'),
          assistant: profile,
          sourceLanguage: languageName(from), targetLanguage: languageName(to),
          focus: localSession?.focus ?? [],
          translationOnly: !!localSession,
        }, updateTranslation, localSession ? batches.signal(localSession.id) : undefined);
        if (localSession && batches.isDiscarded(localSession.id)) return;
        updateTranslation(result.translation, result.explanation);
        if (localSession) {
          void batches.translated(localSession.id, { ...segment, ...result }).catch(() => {
            if (sessionRef.current?.id === localSession.id) setAnalysisError('تعذّرت مزامنة الترجمة. تبقى محفوظة على الجهاز لإعادة المحاولة.');
          });
          setSessions((items) => items.map((item) => item.id === localSession.id ? { ...item, updated_at: new Date().toISOString() } : item));
        }
      } catch (error) {
        if (localSession && batches.isDiscarded(localSession.id)) return;
        if (localSession ? sessionRef.current?.id === localSession.id : !sessionRef.current) {
          if (!localSession) updateTranslation('', '');
          setRecognitionError(error instanceof Error ? error.message : 'تعذّرت ترجمة العبارة.');
        }
      }
    });
    queueRef.current = request.then(() => undefined, () => undefined);
    void request.finally(() => {
      queuedTranslations.current -= 1;
      if (!queuedTranslations.current) setBusy(false);
    });
  };

  const displayPartial = (text: string) => {
    if (speechScreen.current === 'text') setManualText(text);
    else {
      if (!text.trim()) return;
      const next = reviseUtterance(assistantDraftRef.current, text, uid);
      currentSpeechTime.current ??= { start: Date.now() };
      speechTimes.current.set(next.id, currentSpeechTime.current);
      assistantDraftRef.current = next;
      setAssistantDraft(next);
    }
  };
  const acceptSpeech = (text: string) => {
    if (speechScreen.current === 'text') setManualText(text);
    else persistFinalText(text);
  };
  const acceptLiveUtterance = (turn: LiveUtterance, final: boolean, target: Language) => {
    if (activeEngine.current !== 'qwen-live') return;
    const text = withSpeaker({ ...turn, text: turn.text.trim() });
    if (speechScreen.current === 'text') {
      if (final && text && turn.translation.trim()) {
        liveManualResult.current = { text, target, translation: turn.translation };
      }
      setManualText(text);
      setManualTranslation(turn.translation);
      return;
    }
    if (final && text) persistFinalText(text, turn);
    setLiveDrafts((items) => {
      if (final) return items.filter(({ id }) => id !== turn.id);
      if (items.some(({ id }) => id === turn.id)) return items.map((item) => item.id === turn.id ? { ...turn, start: turn.start ?? item.start } : item);
      if (!turn.start) return [...items, { ...turn, start: Date.now() }];
      return [...items, turn];
    });
  };
  const finishSpeech = (error?: string) => {
    if (speechScreen.current === 'assistant' && sessionRef.current) {
      const session = sessionRef.current;
      batches.flush(session.id, getAssistant(session.assistant_id, assistants));
    }
    assistantDraftRef.current = null;
    setAssistantDraft(null);
    speechScreen.current = 'home';
    currentSpeechTime.current = null;
    activeEngine.current = null;
    setListening(false);
    setRecognitionStarting(false);
    setLiveDrafts([]);
    if (error) setRecognitionError(error);
  };
  useSpeechRecognitionEvent('start', () => {
    if (activeEngine.current !== 'phone') return;
    setListening(true); setRecognitionStarting(false); setRecognitionError('');
  });
  const markSpeech = (speaking: boolean) => {
    if (speaking) currentSpeechTime.current = { start: Date.now() };
    else if (currentSpeechTime.current) currentSpeechTime.current.end = Date.now();
  };
  useSpeechRecognitionEvent('speechstart', () => { if (activeEngine.current === 'phone') markSpeech(true); });
  useSpeechRecognitionEvent('speechend', () => { if (activeEngine.current === 'phone') markSpeech(false); });
  useSpeechRecognitionEvent('result', (event) => {
    if (activeEngine.current !== 'phone') return;
    const text = event.results[0]?.transcript?.trim() ?? '';
    if (!text) return;
    if (event.isFinal) acceptSpeech(text);
    else displayPartial(text);
  });
  useSpeechRecognitionEvent('end', () => {
    if (activeEngine.current === 'phone') finishSpeech();
    phoneStopped.current?.();
  });
  useSpeechRecognitionEvent('error', (event) => {
    if (activeEngine.current !== 'phone') return;
    finishSpeech(event.error === 'aborted' || event.error === 'no-speech' ? undefined : `${event.message || event.error}. تأكد من اتصال الإنترنت وخدمة التعرف في الهاتف.`);
  });

  const stopListening = () => {
    if (activeEngine.current === 'qwen' || activeEngine.current === 'qwen-live') qwen.stop();
    if (activeEngine.current === 'phone') ExpoSpeechRecognitionModule.stop();
  };
  const leaveSpeech = (next: Screen) => {
    cancelDictation(false);
    if (activeEngine.current === 'phone') ExpoSpeechRecognitionModule.abort();
    if (activeEngine.current === 'qwen' || activeEngine.current === 'qwen-live') qwen.cancel();
    finishSpeech();
    setRevealId(undefined);
    setRecognitionError('');
    setScreen(next);
  };
  const startListening = async (lang = sourceLanguage) => {
    if (dictation.current) return;
    setRecognitionError('');
    if (activeEngine.current) { stopListening(); return; }
    activeEngine.current = speechEngine;
    speechScreen.current = screen;
    if (screen === 'text') liveManualResult.current = null;
    savedFinalRef.current = '';
    setRecognitionStarting(true);
    if (speechEngine !== 'phone') {
      const target = (screen === 'assistant' ? currentSession?.target_language : targetLanguage) === 'zh-CN' ? 'zh-CN' : 'ar-SA';
      await qwen.start(speechEngine === 'qwen-live'
        ? {
          type: 'translate', target, onUtterance: (turn, final) => acceptLiveUtterance(turn, final, target), newId: uid,
          speakerOffset: currentSegmentsRef.current.reduce((max, segment) => Math.max(max, speakerNumber(segment.source_text)), 0),
        }
        : { type: 'asr', language: lang }, {
        onStart: () => { setListening(true); setRecognitionStarting(false); },
        onPartial: displayPartial,
        onFinal: acceptSpeech,
        onEnd: finishSpeech,
        onSpeech: markSpeech,
      });
      return;
    }
    try {
      const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (activeEngine.current !== 'phone') return;
      if (!permission.granted) throw new Error('يلزم السماح باستخدام الميكروفون والتعرف على الكلام.');
      ExpoSpeechRecognitionModule.start({ lang, interimResults: true, continuous: true, maxAlternatives: 1, requiresOnDeviceRecognition: false });
    } catch (error) {
      finishSpeech(error instanceof Error ? error.message : 'تعذّر تشغيل التعرف الصوتي.');
    }
  };

  function releaseDictation(resume: boolean, discard = false) {
    const capture = dictation.current;
    if (!capture) return false;
    dictation.current = null;
    clearTimeout(capture.timer);
    const hasAudio = qwen.finishDictation(discard);
    if (resume && capture.engine) {
      resumeToken.current = capture;
      const resumeTranslation = () => {
        if (resumeToken.current !== capture) return;
        resumeToken.current = null;
        if (!activeEngine.current) void startListening((sessionRef.current?.source_language as Language | undefined) ?? sourceLanguage);
      };
      if (capture.waiting) void capture.waiting.then((stopped) => {
        if (stopped) resumeTranslation();
        else if (resumeToken.current === capture) resumeToken.current = null;
      });
      else resumeTranslation();
    }
    return hasAudio;
  }

  function cancelDictation(resume = true) {
    if (!resume) resumeToken.current = null;
    const capture = dictation.current;
    releaseDictation(resume, true);
    capture?.transcription.cancel();
    dictateRequest.current?.transcription.cancel();
    recordedDictation.current?.transcription.cancel();
    dictateRequest.current = null;
    recordedDictation.current = null;
    setDictationState('idle');
    setDictationError('');
  }

  async function submitDictation(capture: DictationCapture) {
    dictateRequest.current = capture;
    setDictationError('');
    setDictationState('transcribing');
    try {
      capture.transcription.finish();
      const text = await capture.transcription.result;
      if (dictateRequest.current !== capture) return;
      setQuestion((previous) => previous.trim() ? `${previous.trim()} ${text}` : text);
      setDictationState('idle');
    } catch (error) {
      if (dictateRequest.current !== capture) return;
      setDictationState('failed');
      setDictationError(error instanceof Error ? error.message : 'تعذّر تفريغ السؤال الصوتي.');
    } finally {
      if (dictateRequest.current === capture) dictateRequest.current = null;
    }
  }

  function confirmDictation() {
    const capture = dictation.current ?? recordedDictation.current;
    if (!capture) {
      if (dictationState === 'failed') void startDictation();
      return;
    }
    const hasAudio = !dictation.current || releaseDictation(true);
    recordedDictation.current = null;
    if (hasAudio) void submitDictation(capture);
    else {
      capture.transcription.cancel();
      setDictationState('idle');
      setDictationError('لم يلتقط الميكروفون صوتًا واضحًا. حاول مرة أخرى.');
    }
  }

  async function startDictation() {
    if (dictation.current || dictateRequest.current || resumeToken.current || recognitionStarting) return;
    Keyboard.dismiss();
    const capture: DictationCapture = { engine: activeEngine.current, transcription: openQuestionTranscription() };
    dictation.current = capture;
    setDictationState('starting');
    setDictationError('');
    void capture.transcription.result.catch((error: Error) => {
      if (dictation.current === capture) releaseDictation(true, true);
      else if (recordedDictation.current === capture) recordedDictation.current = null;
      else return;
      setDictationState('failed');
      setDictationError(error.message);
    });
    try {
      if (capture.engine === 'phone') {
        capture.waiting = new Promise<boolean>((resolve) => {
          const forceStop = setTimeout(() => {
            // Some recognizers wait indefinitely for a final result after stop().
            const partial = assistantDraftRef.current;
            if (partial) persistFinalText(partial.text);
            ExpoSpeechRecognitionModule.abort();
          }, 450);
          const timer = setTimeout(() => { phoneStopped.current = null; resolve(false); }, 3500);
          phoneStopped.current = () => {
            clearTimeout(forceStop);
            clearTimeout(timer);
            phoneStopped.current = null;
            resolve(true);
          };
          ExpoSpeechRecognitionModule.stop();
        });
        const stopped = await capture.waiting;
        capture.waiting = undefined;
        if (!stopped) throw new Error('تعذّر إيقاف التقاط محرك الهاتف مؤقتًا.');
      }
      if (dictation.current !== capture) return;
      await qwen.startDictation((level) => dictationWave.current?.(level), capture.transcription.append);
      if (dictation.current !== capture) return;
      setDictationState('recording');
      capture.timer = setTimeout(() => {
        if (releaseDictation(true)) {
          recordedDictation.current = capture;
          setDictationState('ready');
        } else {
          capture.transcription.cancel();
          setDictationState('idle');
          setDictationError('لم يلتقط الميكروفون صوتًا واضحًا. حاول مرة أخرى.');
        }
      }, dictationLimitMs);
    } catch (error) {
      if (dictation.current !== capture) return;
      releaseDictation(true, true);
      capture.transcription.cancel();
      setDictationState('idle');
      setDictationError(error instanceof Error ? error.message : 'تعذّر تشغيل الإملاء.');
    }
  }

  const stopDictationOnBackground = useRef(cancelDictation);
  const dictationPhase = useRef(dictationState);
  stopDictationOnBackground.current = cancelDictation;
  dictationPhase.current = dictationState;
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      // The Android permission prompt can briefly background the activity.
      if (state === 'background' && dictationPhase.current !== 'starting') stopDictationOnBackground.current(false);
    });
    return () => subscription.remove();
  }, []);

  const openNewSession = (assistant = builtIns[1]) => {
    setAssistantChoice(assistant); setSessionTitle(''); setSessionContext(''); setFocus([]);
    setSourceLanguage('zh-CN'); setTargetLanguage('ar-SA'); setScreen('newSession');
  };
  const beginSession = async () => {
    if (deletionInFlight.current === 'all' || creatingSession.current) return;
    if (!sessionTitle.trim()) { Alert.alert('اسم الجلسة مطلوب', 'اكتب اسماً قصيراً للجلسة قبل البدء.'); return; }
    speechTimes.current.clear();
    creatingSession.current = true;
    setBusy(true);
    try {
      const session = await createSession({ title: sessionTitle.trim(), context: sessionContext.trim(), assistant_id: assistantChoice.id, source_language: sourceLanguage, target_language: targetLanguage, focus });
      setCurrentSession(session); sessionRef.current = session; setSegments([]); currentSegmentsRef.current = []; setMessages([]); currentMessagesRef.current = [];
      legacySummaryEligible.current = null;
      setAnalysisError(''); setAnswering(false); setAnswerDraft(''); setSummaryPending(false); setQuestion('');
      savedFinalRef.current = ''; setSessions((items) => [session, ...items]); setScreen('assistant');
    } catch (error) { Alert.alert('تعذّر حفظ الجلسة', error instanceof Error ? error.message : 'تحقق من الإنترنت وحاول مجدداً.'); }
    finally { creatingSession.current = false; setBusy(false); }
  };
  const sessionUnavailable = (id: string) => {
    const target = deletionInFlight.current;
    return batches.isDiscarded(id) || target === 'all' || target?.id === id;
  };
  const openSession = async (session: KhateerSession) => {
    if (sessionUnavailable(session.id)) return;
    setBusy(true);
    try {
      if (session.assistant_id === directAssistantId) {
        const pending = readDirectPending(session.id);
        try { await syncDirect(session.id); } catch { /* open the owned local draft if sync is unavailable */ }
        const loaded = await Promise.all([getSession(session.id), listSegments(session.id), listMessages(session.id)])
          .catch((error: unknown) => {
            if (!pending || pending.session.owner_id !== accountOwner) throw error;
            return [pending.session, [], []] as const;
          });
        if (sessionUnavailable(session.id)) return;
        const [saved, parts, chat] = loaded;
        const local = readDirectPending(session.id);
        setDirectConversation({
          session: saved,
          segments: mergeDirectRows([...parts], local?.segments ?? pending?.segments ?? []),
          messages: mergeDirectRows([...chat], local?.messages ?? pending?.messages ?? []),
        });
        setScreen('live');
        return;
      }
      const [fresh, remoteParts, remoteChat] = await Promise.all([getSession(session.id), listSegments(session.id), listMessages(session.id)]);
      if (sessionUnavailable(session.id)) return;
      const byId = new Map(remoteParts.map((part) => [part.id, part]));
      for (const part of batches.localSegments(session.id)) {
        const remote = byId.get(part.id);
        byId.set(part.id, remote ? { ...remote, translation: part.translation || remote.translation } : part);
      }
      const parts = [...byId.values()].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      const chat = [...new Map([...remoteChat, ...pendingQuestions(session.id)].map((message) => [message.id, message])).values()];
      const profile = getAssistant(session.assistant_id, assistants);
      setCurrentSession(fresh); sessionRef.current = fresh; currentSegmentsRef.current = parts; currentMessagesRef.current = chat;
      setSegments(parts); setMessages(chat); setAssistantChoice(getAssistant(session.assistant_id, assistants));
      setAnalysisError(Object.values(fresh.assistant_memory?.batches ?? {}).some((item) => item.status === 'failed') ? 'توجد دفعة لم يكتمل تحليلها.' : '');
      legacySummaryEligible.current = remoteParts.length && remoteParts.every((part) => part.batch_number == null)
        && !fresh.assistant_memory?.revision ? session.id : null;
      setQuestion(''); setAnswering(inFlightQuestions.current.has(session.id)); setAnswerDraft('');
      setSummaryPending(inFlightSummaries.current.has(session.id));
      savedFinalRef.current = ''; setScreen('assistant');
      batches.resume(fresh, parts, profile);
    } catch (error) {
      if (!sessionUnavailable(session.id)) Alert.alert('تعذّر فتح الجلسة', error instanceof Error ? error.message : 'حاول مرة أخرى.');
    }
    finally { setBusy(false); }
  };
  const saveCustomAssistant = async () => {
    if (!newName.trim()) { Alert.alert('اسم المساعد مطلوب'); return; }
    try {
      const item = await addAssistant({ name: newName.trim(), description: newDescription.trim(), duties: newDuties.trim(), skills: newSkills.split(/[،,]/).map((x) => x.trim()).filter(Boolean) });
      setAssistants((items) => [...items, item]); setNewName(''); setNewDescription(''); setNewDuties(''); setNewSkills(''); setScreen('assistants');
    } catch (error) { Alert.alert('تعذّر حفظ المساعد', error instanceof Error ? error.message : 'تحقق من الاتصال.'); }
  };
  const translateManual = async () => {
    const text = manualText.trim();
    if (!text || (activeEngine.current === 'qwen-live' && speechScreen.current === 'text')) return;
    const live = liveManualResult.current;
    if (live?.text === text && live.target === targetLanguage) {
      setManualTranslation(live.translation);
      return;
    }
    setBusy(true); setManualTranslation('');
    try {
      const result = await streamInterpretation({ text, transcript: '', context: '', assistant: builtIns[1], sourceLanguage: languageName(sourceLanguage), targetLanguage: languageName(targetLanguage), focus: [] }, (tr) => setManualTranslation(tr));
      setManualTranslation(result.translation);
    } catch (error) { Alert.alert('تعذّرت الترجمة', error instanceof Error ? error.message : 'تحقق من الإنترنت.'); }
    finally { setBusy(false); }
  };
  const answerQuestion = async (session: KhateerSession, userMessage: KhateerMessage) => {
    if (sessionUnavailable(session.id) || inFlightQuestions.current.has(session.id)) return;
    inFlightQuestions.current.set(session.id, userMessage.id);
    setAnswerDraft('');
    setAnswering(true);
    try {
      const direct = session.assistant_id === directAssistantId;
      if (direct) await syncDirect(session.id);
      await addMessage(session.id, userMessage);
      if (batches.isDiscarded(session.id)) return;
      storePendingQuestions(session.id, pendingQuestions(session.id).filter((message) => message.id !== userMessage.id));
      if (!direct) await batches.syncOriginals(session.id);
      if (batches.isDiscarded(session.id)) return;
      const { reply } = await askSavedQuestion(session.id, userMessage.id, direct ? directProfile : getAssistant(session.assistant_id, assistants), (text) => {
        if (!batches.isDiscarded(session.id) && sessionRef.current?.id === session.id) setAnswerDraft(text);
      }, batches.signal(session.id));
      if (!batches.isDiscarded(session.id) && sessionRef.current?.id === session.id && !currentMessagesRef.current.some((message) => message.id === reply.id)) {
        currentMessagesRef.current = [...currentMessagesRef.current, reply]; setMessages(currentMessagesRef.current);
      }
    } catch (error) {
      if (!batches.isDiscarded(session.id) && sessionRef.current?.id === session.id) Alert.alert('تعذّر الحصول على إجابة', error instanceof Error ? error.message : 'تحقق من الإنترنت.');
    } finally {
      inFlightQuestions.current.delete(session.id);
      if (sessionRef.current?.id === session.id) { setAnswering(false); setAnswerDraft(''); }
    }
  };
  const askAssistant = async () => {
    const text = question.trim();
    if (!text || preparingLubQuestion.current) return;
    let session = currentSession;
    const page = lubPage.current;
    if (screen === 'lub' && page) {
      preparingLubQuestion.current = true;
      try {
        session = await page.ensureSession();
        if (lubPage.current !== page) return;
        sessionRef.current = session;
        setCurrentSession(session);
      } catch (error) {
        if (lubPage.current === page) Alert.alert('تعذّر مزامنة المحادثة', error instanceof Error ? error.message : 'تحقق من الإنترنت.');
        return;
      } finally { preparingLubQuestion.current = false; }
    }
    if (!session || sessionUnavailable(session.id) || inFlightQuestions.current.has(session.id)) return;
    const message: KhateerMessage = { id: uid(), role: 'user', content: text, created_at: new Date().toISOString(), assistant_meta: { version: 1 } };
    try { storePendingQuestions(session.id, [...pendingQuestions(session.id), message]); }
    catch { Alert.alert('تعذّر حفظ السؤال على الجهاز.'); return; }
    currentMessagesRef.current = [...currentMessagesRef.current, message]; setMessages(currentMessagesRef.current); setQuestion('');
    Keyboard.dismiss();
    void answerQuestion(session, message);
  };

  const openLub = (page: OpenDirectAssistant) => {
    lubPage.current = page;
    sessionRef.current = page.session;
    setCurrentSession(page.session);
    currentSegmentsRef.current = page.segments;
    setSegments(page.segments);
    setQuestion('');
    setAnswerDraft('');
    setAnalysisError('');
    setRecognitionError('');
    const id = page.session?.id;
    setAnswering(!!id && inFlightQuestions.current.has(id));
    const initial = directConversation?.session.id === id ? directConversation?.messages ?? [] : [];
    currentMessagesRef.current = id ? mergeDirectRows(initial, pendingQuestions(id)) : [];
    setMessages(currentMessagesRef.current);
    setScreen('lub');
    if (!id) return;
    void listMessages(id).then((saved) => {
      if (lubPage.current !== page) return;
      currentMessagesRef.current = mergeDirectRows(saved, currentMessagesRef.current);
      setMessages(currentMessagesRef.current);
    }).catch(() => {
      if (lubPage.current === page) setRecognitionError('تعذّر تحميل بعض الرسائل المحفوظة.');
    });
  };

  const closeLub = () => {
    lubPage.current = null;
    cancelDictation(false);
    setScreen('live');
  };
  const summarize = async () => {
    if (!currentSession || sessionUnavailable(currentSession.id) || legacySummaryEligible.current !== currentSession.id || inFlightSummaries.current.has(currentSession.id)) return;
    const highlights = sessionHighlights(currentSession.assistant_memory, currentSession.summary);
    if (highlights.summary || highlights.points.length) return;
    inFlightSummaries.current.add(currentSession.id);
    setSummaryPending(true);
    try {
      const transcript = currentSegmentsRef.current.map((x) => `الأصل: ${x.source_text}\nالترجمة: ${x.translation}\nالشرح: ${x.explanation}`).join('\n\n');
      const summary = await assistantRequest({ mode: 'summary', transcript, context: currentSession.context, assistant: assistantChoice }, batches.signal(currentSession.id));
      if (batches.isDiscarded(currentSession.id)) return;
      await updateSession(currentSession.id, { summary });
      if (batches.isDiscarded(currentSession.id)) return;
      const updatedAt = new Date().toISOString();
      setSessions((items) => items.map((item) => item.id === currentSession.id ? { ...item, summary, updated_at: updatedAt } : item));
      if (sessionRef.current?.id === currentSession.id) {
        const next = { ...sessionRef.current, summary, updated_at: updatedAt };
        sessionRef.current = next;
        setCurrentSession(next);
      }
    } catch (error) {
      if (sessionRef.current?.id === currentSession.id) Alert.alert('تعذّر إعداد الملخص', error instanceof Error ? error.message : 'تحقق من الإنترنت.');
    } finally {
      inFlightSummaries.current.delete(currentSession.id);
      if (sessionRef.current?.id === currentSession.id) setSummaryPending(false);
    }
  };
  const shareSession = async () => {
    if (!currentSession) return;
    const highlights = sessionHighlights(currentSession.assistant_memory, currentSession.summary);
    const points = highlights.points.map((fact) => fact.text).join('\n');
    const body = [currentSession.title, ...currentSegmentsRef.current.map((item) => `${item.source_text}\n${item.translation}\n${item.explanation}`), highlights.summary, points].filter(Boolean).join('\n\n');
    await Share.share({ message: body });
  };

  const submitDeletion = async (target: SessionDeletionTarget) => {
    if (deletionInFlight.current || (target === 'all' && creatingSession.current)) return;
    deletionInFlight.current = target;
    setDeleting(target);

    try {
      const active = sessionRef.current;
      await waitForDirectSync(target === 'all' ? undefined : [target.id]);
      const { owner, ids, count } = await deleteSavedSessions(target, active ? [...sessions, active] : sessions);
      const removed = new Set(ids);
      if (target === 'all') catalogRevision.current++;
      for (const id of removed) {
        batches.discard(id);
        inFlightQuestions.current.delete(id);
        inFlightSummaries.current.delete(id);
      }
      setSessions((items) => items.filter((item) => !removed.has(item.id) && (target !== 'all' || item.owner_id !== owner)));

      const current = sessionRef.current;
      if (current && removed.has(current.id)) {
        cancelDictation(false);
        if (speechScreen.current === 'assistant') {
          if (activeEngine.current === 'phone') ExpoSpeechRecognitionModule.abort();
          if (activeEngine.current === 'qwen' || activeEngine.current === 'qwen-live') qwen.cancel(true);
          finishSpeech();
        }
        sessionRef.current = null;
        currentSegmentsRef.current = [];
        currentMessagesRef.current = [];
        legacySummaryEligible.current = null;
        savedFinalRef.current = '';
        setCurrentSession(null);
        setSegments([]); setMessages([]);
        setQuestion(''); setAnswerDraft('');
        setAnswering(false); setSummaryPending(false); setAnalysisError(''); setRecognitionError('');
        setScreen((previous) => previous === 'assistant' ? 'history' : previous);
      }

      try { clearDeletedSessions(owner, ids); }
      catch {
        Alert.alert('تم الحذف من Supabase', 'تعذّر تنظيف بعض بيانات الجهاز. سيعيد التطبيق المحاولة عند فتحه مجدداً.', [{ text: 'موافق' }]);
        return;
      }
      const message = target === 'all' ? (count ? 'حُذفت جميع المحادثات' : 'لا توجد محادثات محفوظة') : 'حُذفت الجلسة';
      Alert.alert(message, undefined, [{ text: 'موافق' }]);
    } catch (error) {
      Alert.alert('تعذّر تأكيد الحذف', error instanceof Error ? error.message : 'تحقق من الاتصال وحاول مرة أخرى.', [{ text: 'موافق' }]);
    } finally {
      deletionInFlight.current = null;
      setDeleting(null);
    }
  };

  const confirmSessionDeletion = (session: KhateerSession) => {
    Alert.alert('حذف الجلسة؟', 'سيُحذف سجل «' + session.title + '» وكل محتوى المحادثة. لا يمكن التراجع من التطبيق.', [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'حذف الجلسة', style: 'destructive', onPress: () => void submitDeletion(session) },
    ], { cancelable: true });
  };

  const showSessionOptions = (session: KhateerSession) => {
    if (deletionInFlight.current || batches.isDiscarded(session.id)) return;
    Alert.alert('خيارات الجلسة', session.title, [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'فتح الجلسة', onPress: () => void openSession(session) },
      { text: 'حذف الجلسة…', style: 'destructive', onPress: () => confirmSessionDeletion(session) },
    ], { cancelable: true });
  };

  const confirmDeleteAll = () => {
    if (deletionInFlight.current) return;
    Alert.alert('حذف جميع المحادثات؟', 'سيُحذف سجل المحادثات ومحتوى الجلسات الخاصة بهذا الحساب. لا يمكن التراجع من التطبيق.', [
      { text: 'إلغاء', style: 'cancel' },
      { text: 'متابعة', style: 'destructive', onPress: () => {
        Alert.alert('تأكيد الحذف النهائي', 'هل تريد حذف جميع محادثات هذا الحساب الآن؟', [
          { text: 'إلغاء', style: 'cancel' },
          { text: 'حذف جميع المحادثات', style: 'destructive', onPress: () => void submitDeletion('all') },
        ], { cancelable: true });
      } },
    ], { cancelable: true });
  };

  const switchTab = (next: Screen) => {
    if (next === 'live') setDirectConversation(null);
    setScreen(next); setBackendError('');
  };
  const selectedAssistant = useMemo(() => currentSession ? getAssistant(currentSession.assistant_id, assistants) : assistantChoice, [currentSession, assistants, assistantChoice]);
  if (!fontsLoaded) return <View style={styles.root}><ActivityIndicator color={C.amber} /></View>;

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar style="light" />
      {backendError ? <Pressable onPress={() => setBackendError('')} style={styles.warning}><Text style={styles.warningText}>{backendError}</Text></Pressable> : null}
      {screen === 'home' && <HomeScreen onText={() => switchTab('text')} onAssistant={() => openNewSession(builtIns[1])} onLive={() => switchTab('live')} onAddresses={() => Alert.alert('عناوين مفيدة', 'مركز التجارة: ييوو، تشجيانغ\nسوق الإلكترونيات: قوانغتشو\nالمطار: اختر المدينة التي تزورها.')} onImages={() => undefined} onTab={switchTab} />}
      {screen === 'assistants' && <AssistantList assistants={assistants} onChoose={openNewSession} onAdd={() => switchTab('addAssistant')} onTab={switchTab} />}
      {screen === 'history' && <HistoryScreen sessions={sessions} deleting={deleting} onOpen={openSession} onOptions={showSessionOptions} onTab={switchTab} />}
      {screen === 'newSession' && <NewSessionScreen assistants={assistants} assistant={assistantChoice} title={sessionTitle} context={sessionContext} source={sourceLanguage} target={targetLanguage} focus={focus} busy={busy} onBack={() => setScreen('assistants')} onAssistant={setAssistantChoice} onTitle={setSessionTitle} onContext={setSessionContext} onSource={setSourceLanguage} onTarget={setTargetLanguage} onFocus={setFocus} onBegin={beginSession} />}
      {(screen === 'live' || screen === 'lub') && <View style={screen === 'live' ? { flex: 1 } : { display: 'none' }}>
      <DirectTranslationScreen initial={directConversation} qwen={qwen} owner={accountOwner} newId={uid}
        onAssistant={openLub}
        canSave={(id) => !sessionUnavailable(id)}
        onBack={() => setScreen(directConversation ? 'history' : 'home')}
        onSaved={(saved) => {
          if (!sessionUnavailable(saved.id)) {
            catalogRevision.current++;
            setSessions((items) => [saved, ...items.filter(({ id }) => id !== saved.id)]);
          }
        }} /></View>}
      {(screen === 'assistant' || screen === 'lub') && <AssistantConversation key={screen === 'lub' ? 'lub' : currentSession?.id} standalone={screen === 'lub'} session={currentSession} assistant={screen === 'lub' ? directProfile : selectedAssistant} segments={segments} messages={messages} draft={assistantDraft} liveDrafts={liveDrafts} times={speechTimes.current} revealId={revealId} showPinyin={showPinyin} font={conversationFont} question={question} answering={answering} answeringQuestionId={currentSession ? inFlightQuestions.current.get(currentSession.id) : undefined} answerDraft={answerDraft} summaryPending={summaryPending} analysisError={analysisError} listening={listening} starting={recognitionStarting} cloud={speechEngine !== 'phone'} error={recognitionError} onBack={screen === 'lub' ? closeLub : () => leaveSpeech('history')} onStop={stopListening} onMic={() => void startListening((currentSession?.source_language as Language | undefined) ?? sourceLanguage)} onQuestion={setQuestion} onAsk={askAssistant} dictationState={dictationState} dictationWave={dictationWave} dictationError={dictationError}
        onDictationStart={() => void startDictation()} onDictationConfirm={() => confirmDictation()} onDictationCancel={() => cancelDictation()} onRetryQuestion={(message) => { if (currentSession) void answerQuestion(currentSession, message); }} onRetryAnalysis={() => { if (currentSession) { setAnalysisError(''); batches.retry(currentSession.id, selectedAssistant); } }} onSummary={() => void summarize()} onShare={() => void shareSession()} />}
      {screen === 'text' && <TextTranslationScreen source={sourceLanguage} target={targetLanguage} text={manualText} result={manualTranslation} busy={busy} listening={listening} starting={recognitionStarting} cloud={speechEngine !== 'phone'} error={recognitionError} onBack={() => leaveSpeech('home')} onSource={setSourceLanguage} onTarget={setTargetLanguage} onSwap={() => { setSourceLanguage(targetLanguage); setTargetLanguage(sourceLanguage); }} onText={setManualText} onTranslate={() => void translateManual()} onMic={() => void startListening(sourceLanguage)} />}
      {screen === 'settings' && <SettingsScreen pinyin={showPinyin} onPinyin={(value) => { savePinyin(value); setShowPinyin(value); }} font={conversationFont} onFontChange={(font) => { saveConversationFont(font); setConversationFont(font); }} engine={speechEngine} onEngineChange={(engine) => { localStorage.setItem(speechEngineKey, engine); setSpeechEngine(engine); }} onBack={() => setScreen('home')} onManageData={() => setScreen('savedData')} />}
      {screen === 'savedData' && <SavedDataScreen deleting={deleting === 'all'} onBack={() => setScreen('settings')} onDelete={confirmDeleteAll} />}
      {screen === 'addAssistant' && <AddAssistantScreen name={newName} description={newDescription} duties={newDuties} skills={newSkills} onBack={() => setScreen('assistants')} onName={setNewName} onDescription={setNewDescription} onDuties={setNewDuties} onSkills={setNewSkills} onSave={() => void saveCustomAssistant()} />}
      {languagePicker && <LanguagePicker value={languagePicker === 'source' ? sourceLanguage : targetLanguage} onClose={() => setLanguagePicker(null)} onChoose={(value) => { languagePicker === 'source' ? setSourceLanguage(value) : setTargetLanguage(value); setLanguagePicker(null); }} />}
    </SafeAreaView>
  );
}

function AppHeader({ title, onBack, subtitle }: { title: string; onBack?: () => void; subtitle?: string }) {
  return <View style={styles.header}><View style={styles.headerRow}>{onBack ? <Pressable onPress={onBack} style={styles.back}><Text style={styles.backText}>‹</Text></Pressable> : <BrandMark />}<Text style={styles.headerTitle}>{title}</Text></View>{subtitle ? <Text style={styles.headerSubtitle}>{subtitle}</Text> : null}</View>;
}
function BrandMark() { return <Image source={require('./assets/brand-mark.png')} style={styles.brandMark} accessibilityLabel="شعار خطير AI" />; }
function BottomNav({ active, onTab, onLive }: { active: Screen; onTab: (screen: Screen) => void; onLive: () => void }) {
  const items: Array<{ key: Screen; label: string; image: number }> = [
    { key: 'settings', label: 'الاعدادات', image: require('./assets/nav-settings.png') }, { key: 'history', label: 'السجل', image: require('./assets/nav-history.png') },
    { key: 'assistants', label: 'المساعدين', image: require('./assets/nav-assistants.png') }, { key: 'home', label: 'الترجمات', image: require('./assets/nav-translations.png') },
  ];
  return <View style={styles.navWrap}><View style={styles.nav}>{items.map((item) => <Pressable key={item.key} onPress={() => onTab(item.key)} style={[styles.navItem, active === item.key && styles.navActive]}><Image source={item.image} style={styles.navImage} resizeMode="contain" tintColor={active === item.key ? C.amber : '#c28f41'} /><Text style={[styles.navLabel, active === item.key && styles.navActiveText]}>{item.label}</Text></Pressable>)}</View><Pressable onPress={onLive} style={styles.navLive}><View style={styles.liveChatIcon}><View style={styles.liveChatBubble}><View style={styles.liveChatDots}><View style={styles.liveChatDot} /><View style={styles.liveChatDot} /><View style={styles.liveChatDot} /></View></View><View style={styles.liveChatTail} /></View></Pressable></View>;
}
function ScreenFrame({ children, active, onTab, onLive, scroll = true }: { children: React.ReactNode; active: Screen; onTab: (screen: Screen) => void; onLive: () => void; scroll?: boolean }) {
  return <View style={styles.frame}>{scroll ? <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={styles.scrollContent}>{children}</ScrollView> : children}<BottomNav active={active} onTab={onTab} onLive={onLive} /></View>;
}
function CardGrid({ children, home = false }: { children: React.ReactNode; home?: boolean }) {
  const cards = Children.toArray(children);
  const rows = [];
  for (let index = 0; index < cards.length; index += 2) {
    rows.push(<View key={index} style={styles.cardRow}>
      <View style={styles.cardCell}>{cards[index]}</View>
      <View style={styles.cardCell}>{cards[index + 1]}</View>
    </View>);
  }
  return <View style={[styles.cardGrid, home && styles.homeGrid]}>{rows}</View>;
}
function HomeScreen({ onText, onAssistant, onLive, onAddresses, onImages, onTab }: { onText: () => void; onAssistant: () => void; onLive: () => void; onAddresses: () => void; onImages: () => void; onTab: (screen: Screen) => void }) {
  const cards = [
    { title: 'ترجمة كتابية', desc: 'ترجم أي شيء بسرعة', image: require('./assets/tile-text.png'), onPress: onText, disabled: false },
    { title: 'ترجمة مع مساعد', desc: 'استدعي مساعدك الشخصي ليشرح لك', image: require('./assets/tile-assistant.png'), onPress: onAssistant, disabled: false },
    { title: 'عناوين مفيدة', desc: 'عناوين سياحية وتجارية بالصين', image: require('./assets/tile-addresses.png'), onPress: onAddresses, disabled: false },
    { title: 'ترجمة الصور', desc: 'ستتوفر لاحقاً', image: require('./assets/tile-images.png'), onPress: onImages, disabled: true },
  ];
  return <ScreenFrame active="home" onTab={onTab} onLive={onLive}><View style={styles.homeHeader}><View style={styles.homeBrand}><BrandMark /><Text style={styles.homeBrandText}>KHATEER AI</Text></View></View><CardGrid home>{cards.map((item) => <Pressable key={item.title} disabled={item.disabled} onPress={item.onPress} style={[styles.featureCard, item.disabled && styles.cardDisabled]}><Text style={styles.featureTitle}>{item.title}</Text><Text style={styles.featureDesc}>{item.desc}</Text><View style={styles.featureIcon}><Image source={item.image} style={styles.tileIllustration} resizeMode="contain" /></View></Pressable>)}</CardGrid></ScreenFrame>;
}
function AssistantList({ assistants, onChoose, onAdd, onTab }: { assistants: KhateerAssistant[]; onChoose: (assistant: KhateerAssistant) => void; onAdd: () => void; onTab: (screen: Screen) => void }) {
  const business = assistants.find((item) => item.id === 'business') ?? builtIns[1];
  const travel = assistants.find((item) => item.id === 'travel') ?? builtIns[0];
  const culture = assistants.find((item) => item.id === 'culture') ?? builtIns[2];
  const custom = assistants.filter((item) => !item.builtin);
  const renderAssistant = (item: KhateerAssistant) => {
    const avatar = item.id === 'travel' ? require('./assets/assistant-travel.png') : item.id === 'business' ? require('./assets/assistant-business.png') : item.id === 'culture' ? require('./assets/assistant-culture.png') : null;
    return <Pressable key={item.id} onPress={() => onChoose(item)} style={styles.featureCard}><Text style={styles.featureTitle}>{item.name}</Text><Text style={styles.featureDesc}>{item.description}</Text><View style={styles.emojiAvatar}>{avatar ? <Image source={avatar} style={styles.assistantIllustration} resizeMode="contain" /> : <Text style={styles.avatarText}>{item.name.slice(0, 1)}</Text>}</View></Pressable>;
  };
  return <ScreenFrame active="assistants" onTab={onTab} onLive={() => onChoose(business)}><AppHeader title="المساعدين" /><CardGrid>{renderAssistant(business)}{renderAssistant(travel)}<Pressable onPress={onAdd} style={[styles.featureCard, styles.addCard]}><Text style={styles.featureTitle}>إضافة مساعد</Text><View style={styles.plusIcon}><View style={styles.plusCircle}><Text style={styles.plusText}>＋</Text></View></View></Pressable>{renderAssistant(culture)}{custom.map((item) => renderAssistant(item))}</CardGrid></ScreenFrame>;
}
function HistoryScreen({ sessions, deleting, onOpen, onOptions, onTab }: {
  sessions: KhateerSession[]; deleting: SessionDeletionTarget | null;
  onOpen: (session: KhateerSession) => void; onOptions: (session: KhateerSession) => void; onTab: (screen: Screen) => void;
}) {
  return <ScreenFrame active="history" onTab={onTab} onLive={() => onTab('live')}>
    <AppHeader title="السجل" subtitle="الترجمة المباشرة والجلسات الذكية" />
    {sessions.length ? sessions.map((item) => {
      const pending = deleting === 'all' || deleting?.id === item.id;
      return <View key={item.id} style={styles.historyRow}>
        <Pressable disabled={deleting !== null} accessibilityRole="button" accessibilityLabel={'خيارات جلسة ' + item.title}
          onPress={() => onOptions(item)} style={styles.historyOptions}>
          {pending ? <ActivityIndicator color={C.amber} /> : <Text style={styles.historyGlyph}>⋯</Text>}
        </Pressable>
        <Pressable accessibilityRole="button" disabled={pending} onPress={() => onOpen(item)}
          onLongPress={deleting === null ? () => onOptions(item) : undefined} style={styles.historySession}>
          <View style={styles.historyAvatar}><Text>{item.assistant_id === directAssistantId ? 'لُب' : item.assistant_id === 'travel' ? '👩🏻‍💼' : '👨🏻‍💼'}</Text></View>
          <View style={styles.historyDetails}>
            <Text style={styles.historyTitle}>{item.title}</Text>
            <Text style={styles.historyDate}>{item.assistant_id === directAssistantId ? 'ترجمة مباشرة · ' : ''}{formatDate(item.created_at)}</Text>
          </View>
        </Pressable>
      </View>;
    }) : <EmptyMessage text="ستظهر جلساتك المحفوظة هنا بعد بدء محادثة مع مساعد." />}
  </ScreenFrame>;
}


type TranscriptProps = {
  segments: KhateerSegment[]; draft: UtteranceDraft | null; liveDrafts: LiveUtterance[];
  times: Map<string, SpeechTiming>; showPinyin: boolean; revealId?: string;
};



function TranslationLine({ text, reveal, fontOffset, showPinyin, onCopy }: {
  text: string; reveal: boolean; fontOffset: number; showPinyin: boolean; onCopy?: (text: string) => void;
}) {
  const [visible, setVisible] = useState<{ text: string; count: number }>();
  const steps = useMemo(() => reveal ? revealSteps(text) : [], [reveal, text]);
  useEffect(() => {
    if (!reveal || steps.length < 2) return;
    setVisible({ text, count: Math.ceil(steps.length / 3) });
    const advance = setTimeout(() => setVisible({ text, count: Math.ceil(steps.length * 2 / 3) }), 30);
    const done = setTimeout(() => setVisible({ text, count: steps.length }), 65);
    return () => { clearTimeout(advance); clearTimeout(done); };
  }, [reveal, steps, text]);
  const rendered = reveal && steps.length > 1
    ? steps.slice(0, visible?.text === text ? visible.count : Math.ceil(steps.length / 3)).join('') : text;
  return <>
    <Text onLongPress={onCopy ? () => onCopy(text) : undefined} style={[styles.assistantSegmentTranslation, textDirection(text),
      { fontSize: 18 + fontOffset, lineHeight: 28 + fontOffset }]}>{rendered}</Text>
    {showPinyin && <Pronunciation text={rendered} />}
  </>;
}

function Pronunciation({ text }: { text: string }) {
  const rendered = useMemo(() => chinesePronunciation(text), [text]);
  return rendered ? <Text style={styles.pinyinLine}>{rendered}</Text> : null;
}

const textDirection = (text: string) => /\p{Script=Arabic}/u.test(text.replace(/^المتحدث \d+: /u, ''))
  && !hasHanzi(text) ? styles.assistantArabic : styles.assistantChinese;

const AssistantUtterance = memo(function AssistantUtterance({
  id, text, translation, partial, highlightOpacity, onPosition, onCopy, fontOffset, boundary, showPinyin, reveal,
}: {
  id: string; text: string; translation: string; partial: boolean; highlightOpacity?: Animated.Value;
  onCopy?: (text: string) => void; fontOffset: number; onPosition?: (id: string, y: number) => void;
  boundary: boolean; showPinyin: boolean; reveal: boolean;
}) {
  return <View collapsable={false} onLayout={onPosition ? ({ nativeEvent }) => onPosition(id, nativeEvent.layout.y) : undefined}
    style={[styles.assistantUtterance, boundary && styles.paragraphBoundary]}>
    {highlightOpacity && <Animated.View pointerEvents="none" style={[styles.highlightedSegment, { opacity: highlightOpacity }]} />}
    {!!text && <Text onLongPress={onCopy ? () => onCopy(text) : undefined} style={[styles.assistantOriginal, partial && styles.assistantPartial,
      textDirection(text), { fontSize: 14 + fontOffset, lineHeight: 22 + fontOffset }]}>{text}</Text>}
    {showPinyin && <Pronunciation text={text} />}
    {!!translation && <TranslationLine text={translation} reveal={reveal} fontOffset={fontOffset} showPinyin={showPinyin} onCopy={onCopy} />}
  </View>;
});

function TranscriptRows({ segments, draft, liveDrafts, times, revealId, showPinyin, fontOffset, onPosition, onCopy, highlight, highlightOpacity }: TranscriptProps & {
  fontOffset: number; onPosition?: (id: string, y: number) => void; onCopy?: (text: string) => void;
  highlight?: string | null; highlightOpacity?: Animated.Value;
}) {
  const rows = segments.map((segment) => ({
    id: segment.id, text: segment.source_text, translation: segment.translation, partial: false,
    ...(times.get(segment.id) ?? { start: Date.parse(segment.created_at) }),
    speaker: speakerNumber(segment.source_text) || undefined,
  }));
  const ids = new Set(rows.map(({ id }) => id));
  if (draft && !ids.has(draft.id)) rows.push({
    ...draft, translation: '', partial: true, ...(times.get(draft.id) ?? { start: Date.now() }), speaker: undefined,
  });
  for (const turn of liveDrafts) {
    if (!ids.has(turn.id)) rows.push({ ...turn, text: withSpeaker(turn), partial: true, start: turn.start ?? Date.now(), speaker: turn.speaker });
  }
  rows.sort((a, b) => a.start - b.start);
  const starts = paragraphStarts(rows);
  return rows.length ? rows.map((row, index) =>
    <AssistantUtterance key={row.id} {...row} boundary={index > 0 && starts.has(row.id)} showPinyin={showPinyin}
      fontOffset={fontOffset} onPosition={onPosition} onCopy={onCopy} reveal={revealId === row.id}
      highlightOpacity={highlight === row.id ? highlightOpacity : undefined} />)
    : <Text style={styles.assistantSecondary}>ابدأ التحدث لعرض النص هنا.</Text>;
}

const noSources: AssistantSource[] = [];

function SourceButton({ sources, onOpen }: { sources: AssistantSource[]; onOpen: (sources: AssistantSource[]) => void }) {
  if (!sources.length) return null;
  return <Pressable accessibilityRole="button" accessibilityLabel={sources.length > 1 ? 'اختيار المصدر' : 'الانتقال إلى المصدر'} hitSlop={5}
    onPress={() => onOpen(sources)} style={styles.sourceIconButton}><ConversationIcon name="link" /></Pressable>;
}

const AssistantTurn = memo(function AssistantTurn({ text, chatSize, copy, user, sources, onSources, onRetry }: {
  text: string; chatSize: { fontSize: number; lineHeight: number }; copy: (text: string) => void;
  user?: KhateerMessage; sources?: AssistantSource[]; onSources?: (sources: AssistantSource[]) => void;
  onRetry?: (message: KhateerMessage) => void;
}) {
  return <View style={styles.assistantTurn}>
    {!!user && <Text style={styles.assistantSecondary}>أنت</Text>}
    <Text onLongPress={text ? () => copy(text) : undefined}
      style={[styles.chatText, chatSize, !!user && styles.userQuestion, !text && styles.assistantWaiting]}>
      {text || 'جارٍ إعداد الإجابة…'}
    </Text>
    {sources && onSources && <SourceButton sources={sources} onOpen={onSources} />}
    {user && onRetry && <Pressable accessibilityRole="button" style={styles.assistantSourceChip} onPress={() => onRetry(user)}>
      <Text style={styles.assistantSourceText}>إعادة المحاولة</Text>
    </Pressable>}
  </View>;
});

const waveformBars = 23;
function DictationWaveform({ sink, starting }: { sink: RefObject<((level: number) => void) | null>; starting: boolean }) {
  const [levels, setLevels] = useState<number[]>(() => Array(waveformBars).fill(0));
  useEffect(() => {
    sink.current = (level) => setLevels((previous) => [...previous.slice(1), level]);
    return () => { sink.current = null; };
  }, [sink]);
  return starting ? <Text style={styles.dictationStatus}>تهيئة الميكروفون…</Text> :
    <View style={styles.dictationWave} accessible accessibilityLabel="مستوى صوت التسجيل">
      {levels.map((level, i) => <View key={i} style={[styles.dictationBar, { height: 3 + 27 * Math.sqrt(level), opacity: 0.4 + 0.6 * level }]} />)}
    </View>;
}

type AssistantConversationProps = TranscriptProps & {
  standalone?: boolean;
  session: KhateerSession | null; assistant: KhateerAssistant; segments: KhateerSegment[]; messages: KhateerMessage[];
  draft: UtteranceDraft | null; liveDrafts: LiveUtterance[]; font: ConversationFont; question: string; answering: boolean; answeringQuestionId?: string; answerDraft: string; summaryPending: boolean; analysisError: string;
  listening: boolean; starting: boolean; cloud: boolean; error: string; onBack: () => void; onMic: () => void; onStop: () => void;
  onQuestion: (text: string) => void; onAsk: () => void; onRetryQuestion: (message: KhateerMessage) => void;
  onRetryAnalysis: () => void; onSummary: () => void; onShare: () => void;
  dictationState: DictationState; dictationWave: RefObject<((level: number) => void) | null>; dictationError: string;
  onDictationStart: () => void; onDictationConfirm: () => void; onDictationCancel: () => void;
};

function AssistantConversation({
  standalone = false, session, assistant, segments, messages, draft, liveDrafts, times, revealId, showPinyin, font, question, answering, answeringQuestionId, answerDraft, summaryPending, analysisError,
  listening, starting, cloud, error, onBack, onMic, onStop, onQuestion, onAsk, onRetryQuestion, onRetryAnalysis, onSummary, onShare,
  dictationState, dictationWave, dictationError, onDictationStart, onDictationConfirm, onDictationCancel,
}: AssistantConversationProps) {
  const transcript = useFollowLatest();
  const conversation = useFollowLatest();
  const [highlightsOpen, setHighlightsOpen] = useState(false);
  const [highlight, setHighlight] = useState<string | null>(null);
  const [highlightOpacity] = useState(() => new Animated.Value(0));
  const highlightAnimation = useRef<Animated.CompositeAnimation | null>(null);
  const [sourceChoices, setSourceChoices] = useState<AssistantSource[] | null>(null);
  const [copyNotice, setCopyNotice] = useState('');
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const copyActive = useRef(true);
  const [inputHeight, setInputHeight] = useState(40);
  const recordingQuestion = dictationState === 'starting' || dictationState === 'recording';
  const hasQuestion = !!question.trim();
  const fontOffset = conversationFontOffset(font);
  const chatSize = useMemo(() => ({ fontSize: 16 + fontOffset, lineHeight: 26 + fontOffset }), [fontOffset]);

  const segmentPositions = useRef(new Map<string, number>());
  const pendingJump = useRef<string | null>(null);
  const structure = useRef(segments);
  if (!sameTranscriptStructure(structure.current, segments)) structure.current = segments;
  const sourceSegments = structure.current;
  const segmentIds = useMemo(() => new Set(sourceSegments.map(({ id }) => id)), [sourceSegments]);
  const chosenSegments = sourceChoices ? new Map(segments.map((segment) => [segment.id, segment])) : null;
  const { answered, items } = useMemo(() => {
    const batchDates = new Map(sourceSegments.flatMap((segment) =>
      segment.batch_number ? [[segment.batch_number, segment.created_at] as const] : []));
    const answered = new Set(messages.map((message) => message.assistant_meta?.reply_to));
    const comments = Object.entries(session?.assistant_memory?.batches ?? {})
      .flatMap(([number, entry]) => entry.status === 'finished' && entry.comment?.trim()
        ? [{ key: 'comment-' + number, text: entry.comment, sources: entry.sources ?? noSources,
          date: entry.created_at ?? batchDates.get(Number(number)) ?? '', message: undefined }] : []);
    const turns = messages.map((message) => {
      const replyTo = message.assistant_meta?.reply_to;
      return { key: message.role === 'assistant' && replyTo ? answerRowKey(replyTo) : message.id,
        text: message.content, sources: message.assistant_meta?.sources ?? noSources, date: message.created_at, message };
    });
    return { answered, items: [...comments, ...turns].sort((a, b) => a.date.localeCompare(b.date)) };
  }, [messages, sourceSegments, session?.assistant_memory]);
  const highlights = useMemo(() => sessionHighlights(session?.assistant_memory, session?.summary),
    [session?.assistant_memory, session?.summary]);
  const pendingAnswer = answeringQuestionId && !answered.has(answeringQuestionId);
  const retryQuestion = useRef(onRetryQuestion);
  retryQuestion.current = onRetryQuestion;
  const retrySavedQuestion = useCallback((message: KhateerMessage) => retryQuestion.current(message), []);

  useEffect(() => {
    copyActive.current = true;
    return () => {
      copyActive.current = false;
      clearTimeout(copyTimer.current);
      highlightAnimation.current?.stop();
    };
  }, []);

  const copy = useCallback(async (text: string) => {
    const copied = await setStringAsync(text, { android: { isSensitive: true } }).catch(() => false);
    if (!copyActive.current) return;
    clearTimeout(copyTimer.current);
    setCopyNotice(copied ? 'تم النسخ' : 'تعذّر النسخ');
    copyTimer.current = setTimeout(() => setCopyNotice(''), 1500);
  }, []);

  const { jumpTo } = transcript;
  const finishJump = useCallback(() => {
    const id = pendingJump.current;
    if (!id) return;
    const y = segmentPositions.current.get(id);
    if (y === undefined) return;
    pendingJump.current = null;
    jumpTo(y);
    highlightAnimation.current?.stop();
    highlightOpacity.setValue(1);
    setHighlight(id);
    const animation = Animated.timing(highlightOpacity, { toValue: 0, delay: 850, duration: 850, useNativeDriver: true, isInteraction: false });
    highlightAnimation.current = animation;
    animation.start(({ finished }) => { if (finished) setHighlight(null); });
  }, [highlightOpacity, jumpTo]);
  const onPosition = useCallback((id: string, y: number) => {
    segmentPositions.current.set(id, y);
    finishJump();
  }, [finishJump]);
  const openSource = useCallback((source: AssistantSource) => {
    setSourceChoices(null);
    setHighlightsOpen(false);
    if (standalone) {
      const segment = sourceSegments.find(({ id }) => id === source.segment_id);
      if (segment) Alert.alert('المصدر', [segment.source_text, segment.translation].filter(Boolean).join('\n\n'));
      return;
    }
    pendingJump.current = source.segment_id;
    finishJump();
  }, [finishJump, standalone, sourceSegments]);
  const openSources = useCallback((available: AssistantSource[]) => {
    if (available.length > 1) setSourceChoices(available);
    else if (available[0]) openSource(available[0]);
  }, [openSource]);
  const availableSources = useCallback((sources: AssistantSource[]) => {
    const seen = new Set<string>();
    const filtered = sources.filter((source) => {
      if (!source || !segmentIds.has(source.segment_id) || seen.has(source.segment_id)) return false;
      seen.add(source.segment_id);
      return true;
    });
    return filtered.length === sources.length ? sources : filtered;
  }, [segmentIds]);
  const closeOverlay = () => {
    if (sourceChoices) setSourceChoices(null);
    else setHighlightsOpen(false);
  };
  const copyFeedback = copyNotice ? <View pointerEvents="none" style={styles.copyNotice}>
    <Text accessibilityLiveRegion="polite" style={styles.actionChipText}>{copyNotice}</Text>
  </View> : null;

  const savedChatRows = useMemo(() => items.map((item) => {
    const user = item.message?.role === 'user' ? item.message : undefined;
    const retry = !answering && user?.assistant_meta?.version === 1 && !answered.has(user.id);
    return <AssistantTurn key={item.key} text={item.text} chatSize={chatSize} copy={copy} user={user}
      sources={availableSources(item.sources)} onSources={openSources} onRetry={retry ? retrySavedQuestion : undefined} />;
  }), [items, copy, chatSize, openSources, availableSources, answered, answering, retrySavedQuestion]);
  const chatRows = pendingAnswer ? [...savedChatRows,
    <AssistantTurn key={answerRowKey(answeringQuestionId)} text={answerDraft} chatSize={chatSize} copy={copy} />,
  ] : savedChatRows;
  const assistantPane = <>
    <ScrollView {...conversation.scrollProps} style={styles.assistantScroll} contentContainerStyle={styles.chatScrollContent} keyboardShouldPersistTaps="always">
      {chatRows}
      {!!analysisError && <Pressable accessibilityRole="button" style={styles.assistantSourceChip} onPress={onRetryAnalysis}>
        <Text style={styles.assistantSourceText}>{analysisError} · إعادة المحاولة</Text>
      </Pressable>}
      {!chatRows.length && !answering && !analysisError && <Text style={[styles.chatText, chatSize]}>
        {standalone ? 'اسأل لُب عن محادثة الترجمة.' : 'ستظهر تعليقات المساعد هنا عندما توجد معلومة تستحق التوضيح.'}
      </Text>}
    </ScrollView>
    <LatestButton visible={!conversation.atLatest} label="العودة إلى أحدث الرسائل" onPress={conversation.returnToLatest} />
  </>;

  return (
    <KeyboardAvoidingView style={[styles.standalone, styles.assistantSurface]} behavior={Platform.OS === 'web' ? undefined : 'padding'}>
      <View style={styles.assistantHeader}>
        <Pressable accessibilityRole="button" accessibilityLabel="رجوع" onPress={onBack} style={styles.back}>
          <Text style={styles.backText}>‹</Text>
        </Pressable>
        <View style={styles.assistantHeaderText}>
          <Text numberOfLines={1} style={styles.assistantTitle}>{session?.title ?? (standalone ? 'ترجمة مباشرة' : 'ترجمة مع مساعد')}</Text>
          <Text numberOfLines={1} style={styles.assistantSecondary}>{assistant.name}</Text>
        </View>
      </View>
      {standalone ? <View style={{ flex: 1 }}>{assistantPane}</View> : <ConversationSplit microphone={<RecordingButton listening={listening && !recordingQuestion} starting={starting || recordingQuestion} cloud={cloud} onMic={onMic} onStop={onStop} />} transcript={<>
        <ScrollView {...transcript.scrollProps} style={styles.assistantScroll} keyboardShouldPersistTaps="always" removeClippedSubviews={false}>
          <TranscriptRows segments={segments} draft={draft} liveDrafts={liveDrafts} times={times} revealId={revealId} showPinyin={showPinyin}
            fontOffset={fontOffset} onPosition={onPosition} onCopy={copy} highlight={highlight} highlightOpacity={highlightOpacity} />
        </ScrollView>
        <LatestButton visible={!transcript.atLatest} label="العودة إلى أحدث ترجمة" onPress={transcript.returnToLatest} />
      </>} assistant={assistantPane} />}
      {!!error && <Text style={styles.errorText}>{error}</Text>}
      {!standalone && <View style={styles.actionRow}>
        <Pressable style={styles.actionChip} onPress={onShare}><Text style={styles.actionChipText}>إرسال للمشاركة</Text></Pressable>
        <Pressable style={styles.actionChip} onPress={() => { setHighlightsOpen(true); onSummary(); }}>
          <Text style={styles.actionChipText}>أهم النقاط السابقة</Text>
        </Pressable>
      </View>}
      {dictationState === 'idle' && !!dictationError && <Text accessibilityLiveRegion="polite" style={styles.errorText}>{dictationError}</Text>}
      {dictationState === 'idle' ? <View style={styles.composer}>
        <TextInput value={question} onChangeText={onQuestion} placeholder="اكتب سؤالك…" accessibilityLabel="سؤال المساعد"
          multiline submitBehavior="newline" textAlignVertical="top" placeholderTextColor={C.muted}
          onContentSizeChange={({ nativeEvent }) => setInputHeight(Math.max(40, Math.min(86, Math.ceil(nativeEvent.contentSize.height))))}
          style={[styles.composerInput, { height: hasQuestion ? inputHeight : 40 }]} />
        <Pressable accessibilityRole="button" accessibilityLabel={hasQuestion ? 'إرسال السؤال' : 'إملاء سؤال للمساعد'}
          onPress={hasQuestion ? onAsk : onDictationStart} disabled={hasQuestion ? answering : starting}
          style={[styles.sendCircle, (hasQuestion ? answering : starting) && styles.sendDisabled]}>
          <ConversationIcon name={hasQuestion ? 'send' : 'mic'} color={C.ink} />
        </Pressable>
      </View> : <View style={[styles.composer, styles.dictationComposer]}>
        <Pressable accessibilityRole="button" accessibilityLabel="إلغاء الإملاء" hitSlop={5} style={styles.dictationCancel} onPress={onDictationCancel}>
          <Text style={styles.dictationCancelGlyph}>×</Text>
        </Pressable>
        {recordingQuestion ? <DictationWaveform sink={dictationWave} starting={dictationState === 'starting'} /> :
          <Text accessibilityLiveRegion="polite" style={styles.dictationStatus}>
            {dictationState === 'transcribing' ? 'جارٍ تحويل السؤال إلى نص…' :
              dictationState === 'ready' ? 'انتهى التسجيل. أكّد التفريغ أو ألغِه.' : dictationError}
          </Text>}
        {dictationState === 'transcribing' ? <ActivityIndicator color={C.amber} style={styles.dictationCancel} /> :
          <Pressable accessibilityRole="button" accessibilityLabel={dictationState === 'failed' ? 'إعادة تسجيل السؤال' : 'تأكيد التسجيل'}
            disabled={dictationState === 'starting'} onPress={onDictationConfirm}
            style={[styles.sendCircle, dictationState === 'starting' && styles.sendDisabled]}>
            <Text style={styles.dictationConfirmGlyph}>{dictationState === 'failed' ? '↻' : '✓'}</Text>
          </Pressable>}
      </View>}
      {copyFeedback}
      <Modal visible={highlightsOpen || sourceChoices !== null} transparent animationType="fade" onRequestClose={closeOverlay}>
        <View style={styles.highlightsBackdrop}>
          <View style={styles.highlightsCard}>
            <Text style={styles.sectionLabel}>{sourceChoices ? 'اختر المصدر' : 'أهم النقاط السابقة'}</Text>
            <ScrollView style={styles.highlightsScroll} keyboardShouldPersistTaps="handled">
              {sourceChoices ? sourceChoices.map((source) => {
                const segment = chosenSegments?.get(source.segment_id);
                if (!segment) return null;
                const snippet = source.quote || segment.source_text;
                return <Pressable key={source.segment_id} accessibilityRole="button" onPress={() => openSource(source)} style={styles.sourceChoice}>
                  <ConversationIcon name="link" />
                  <View style={styles.sourceChoiceText}>
                    <Text numberOfLines={2} style={[styles.chatText, chatSize, session?.source_language === 'zh-CN' ? styles.assistantChinese : styles.assistantArabic]}>{snippet}</Text>
                    {!!segment.translation && <Text numberOfLines={2} style={[styles.assistantSecondary, session?.target_language === 'zh-CN' ? styles.assistantChinese : styles.assistantArabic]}>{segment.translation}</Text>}
                  </View>
                </Pressable>;
              }) : <>
                {!!highlights.summary && <Text onLongPress={() => void copy(highlights.summary)} style={[styles.chatText, chatSize]}>{highlights.summary}</Text>}
                {highlights.points.map((point) => <View key={point.id} style={styles.assistantTurn}>
                  <Text style={styles.assistantSecondary}>{pointKind[point.kind]}{point.updated ? ' · أحدث معلومة' : ''}</Text>
                  <Text onLongPress={() => void copy(point.text)} style={[styles.chatText, chatSize]}>{point.text}</Text>
                  {point.source && <SourceButton sources={availableSources([point.source])} onOpen={openSources} />}
                </View>)}
                {!highlights.summary && !highlights.points.length && <Text style={[styles.chatText, chatSize]}>
                  {summaryPending ? 'جارٍ إعداد ملخص الجلسة…' : 'لا توجد نقاط محفوظة بعد.'}
                </Text>}
              </>}
            </ScrollView>
            <Pressable accessibilityRole="button" style={styles.assistantSourceChip} onPress={closeOverlay}>
              <Text style={styles.assistantSourceText}>إغلاق</Text>
            </Pressable>
          </View>
          {copyFeedback}
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}
function TextTranslationScreen({ source, target, text, result, busy, listening, starting, cloud, error, onBack, onSource, onTarget, onSwap, onText, onTranslate, onMic }: { source: Language; target: Language; text: string; result: string; busy: boolean; listening: boolean; starting: boolean; cloud: boolean; error: string; onBack: () => void; onSource: (v: Language) => void; onTarget: (v: Language) => void; onSwap: () => void; onText: (v: string) => void; onTranslate: () => void; onMic: () => void }) {
  return <View style={styles.standalone}><AppHeader title="ترجمة كتابية" onBack={onBack} /><View style={styles.languageRow}><Pressable style={styles.languageButton} onPress={() => onTarget(target === 'ar-SA' ? 'zh-CN' : 'ar-SA')}><Text style={styles.languageLabel}>{languageName(target)}⌄</Text></Pressable><Pressable style={styles.swapButton} onPress={onSwap}><Text style={styles.swapGlyph}>←</Text></Pressable><Pressable style={styles.languageButton} onPress={() => onSource(source === 'ar-SA' ? 'zh-CN' : 'ar-SA')}><Text style={styles.languageLabel}>{languageName(source)}⌄</Text></Pressable></View><View style={styles.textCard}><TextInput value={text} onChangeText={onText} multiline textAlignVertical="top" placeholder="اكتب هنا …" placeholderTextColor={C.pale} style={styles.textInput} /><Pressable onPress={onMic} disabled={starting} style={({ pressed }) => [styles.textMic, cloud && pressed && !listening && styles.sendDisabled]}><Text style={styles.micSmallGlyph}>{starting ? '…' : listening ? '■' : '♩'}</Text></Pressable></View>{error ? <Text style={styles.errorText}>{error}</Text> : null}{result ? <ScrollView style={styles.textResult}><Text style={styles.liveTranslation}>{result}</Text></ScrollView> : null}<Pressable onPress={onTranslate} disabled={busy || !text.trim()} style={styles.primaryButton}><Text style={styles.primaryText}>{busy ? 'جارٍ الترجمة…' : 'ترجم'}</Text></Pressable></View>;
}
function NewSessionScreen({ assistants, assistant, title, context, source, target, focus, busy, onBack, onAssistant, onTitle, onContext, onSource, onTarget, onFocus, onBegin }: { assistants: KhateerAssistant[]; assistant: KhateerAssistant; title: string; context: string; source: Language; target: Language; focus: string[]; busy: boolean; onBack: () => void; onAssistant: (a: KhateerAssistant) => void; onTitle: (s: string) => void; onContext: (s: string) => void; onSource: (l: Language) => void; onTarget: (l: Language) => void; onFocus: (v: string[]) => void; onBegin: () => void }) {
  const [customFocus, setCustomFocus] = useState<string[]>([]);
  const [focusDraft, setFocusDraft] = useState('');
  const [showFocusInput, setShowFocusInput] = useState(false);
  const suggestions = suggestedFocus(assistant);
  // Keep chosen priorities visible when the assistant's suggestions change.
  const options = uniqueFocus([...suggestions, ...customFocus, ...focus]);

  const closeFocusInput = () => {
    setFocusDraft('');
    setShowFocusInput(false);
  };
  const addFocus = () => {
    if (!focusLabel(focusDraft) || busy) return;
    const next = addCustomFocus(focusDraft, options, customFocus, focus);
    setCustomFocus(next.custom);
    onFocus(next.selected);
    closeFocusInput();
  };
  const removeFocus = (item: string) => {
    setCustomFocus(withoutFocus(customFocus, item));
    onFocus(withoutFocus(focus, item));
  };

  return (
    <KeyboardAvoidingView style={styles.standalone} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <AppHeader title="جلسة جديدة" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.formContent} keyboardShouldPersistTaps="handled">
        <Text style={styles.fieldLabel}>اختر المساعد *</Text>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.assistantChoices}>
          {assistants.map((item) => <Pressable key={item.id} onPress={() => onAssistant(item)} style={[styles.assistantChoice, assistant.id === item.id && styles.selectedChoice]}><Text style={styles.choiceText}>{item.name}</Text></Pressable>)}
        </ScrollView>
        <Field label="اسم الجلسة *" value={title} onChange={onTitle} placeholder="لقاء مع مصنع أثاث" />
        <Field label="السياق (اختياري)" value={context} onChange={onContext} multiline placeholder="أخبر المساعد عن سبب اللقاء أو السياق…" />
        <Text style={styles.fieldLabel}>لغة المتحدث *</Text>
        <LanguageToggle value={source} onChange={onSource} />
        <Text style={styles.fieldLabel}>لغة الترجمة *</Text>
        <LanguageToggle value={target} onChange={onTarget} />
        <Text style={styles.fieldLabel}>التركيز على (اختياري)</Text>
        <View style={[styles.focusRow, styles.focusWrap]}>
          {options.map((item) => {
            const selected = hasFocus(focus, item);
            return (
              <View key={item} style={styles.focusOption}>
                <Pressable accessibilityRole="checkbox" accessibilityState={{ checked: selected, disabled: busy }} accessibilityLabel={item} disabled={busy}
                  onPress={() => onFocus(toggleFocus(focus, item))}
                  style={[styles.focusChip, styles.focusLabelChip, selected && styles.focusSelected]}>
                  <Text style={styles.focusText}>{item}{selected ? '  ✓' : ''}</Text>
                </Pressable>
                {hasFocus(customFocus, item) && (
                  <Pressable accessibilityRole="button" accessibilityLabel={'إزالة التركيز: ' + item}
                    disabled={busy} onPress={() => removeFocus(item)} style={styles.focusChip} hitSlop={4}>
                    <Text style={styles.focusText}>×</Text>
                  </Pressable>
                )}
              </View>
            );
          })}
          {!showFocusInput && <Pressable accessibilityRole="button" onPress={() => setShowFocusInput(true)} disabled={busy} style={styles.focusChip}>
            <Text style={styles.focusText}>+ إضافة تركيز</Text>
          </Pressable>}
        </View>
        {showFocusInput && <View style={styles.fieldWrap}>
          <TextInput accessibilityLabel="عنصر تركيز مخصص" autoFocus editable={!busy} value={focusDraft} onChangeText={setFocusDraft}
            placeholder="اكتب عنصر التركيز" placeholderTextColor={C.muted} maxLength={60} textAlign="right"
            returnKeyType="done" onSubmitEditing={addFocus} style={styles.fieldInput} />
          <View style={styles.focusRow}>
            <Pressable accessibilityRole="button" disabled={busy || !focusLabel(focusDraft)} onPress={addFocus}
              style={[styles.focusChip, focusLabel(focusDraft) && styles.focusSelected]}><Text style={styles.focusText}>إضافة</Text></Pressable>
            <Pressable accessibilityRole="button" disabled={busy} onPress={closeFocusInput} style={styles.focusChip}><Text style={styles.focusText}>إلغاء</Text></Pressable>
          </View>
        </View>}
        <Pressable disabled={busy} onPress={onBegin} style={styles.primaryButton}><Text style={styles.primaryText}>{busy ? 'جارٍ الحفظ…' : 'ابدأ الجلسة +'}</Text></Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
function AddAssistantScreen({ name, description, duties, skills, onBack, onName, onDescription, onDuties, onSkills, onSave }: { name: string; description: string; duties: string; skills: string; onBack: () => void; onName: (s: string) => void; onDescription: (s: string) => void; onDuties: (s: string) => void; onSkills: (s: string) => void; onSave: () => void }) {
  return <KeyboardAvoidingView style={styles.standalone} behavior={Platform.OS === 'ios' ? 'padding' : undefined}><AppHeader title="إضافة مساعد" onBack={onBack} /><ScrollView contentContainerStyle={styles.formContent} keyboardShouldPersistTaps="handled"><Field label="اسم المساعد *" value={name} onChange={onName} placeholder="مثال: مساعد المعارض" /><Field label="وصفه الوظيفي" value={description} onChange={onDescription} placeholder="ما خبرة هذا المساعد؟" /><Field label="ماذا يفعل؟" value={duties} onChange={onDuties} multiline placeholder="اكتب تعليماته ومهامه" /><Field label="المهارات (افصل بينها بفاصلة)" value={skills} onChange={onSkills} placeholder="التفاوض، الأسعار، الشحن" /><Pressable onPress={onSave} style={styles.primaryButton}><Text style={styles.primaryText}>حفظ المساعد</Text></Pressable></ScrollView></KeyboardAvoidingView>;
}
function SettingsScreen({ engine, onEngineChange, font, onFontChange, onBack, onManageData, pinyin, onPinyin }: {
  pinyin: boolean; onPinyin: (value: boolean) => void;
  font: ConversationFont; onFontChange: (font: ConversationFont) => void;
  engine: SpeechEngine; onEngineChange: (engine: SpeechEngine) => void; onBack: () => void; onManageData: () => void;
}) {
  return <View style={styles.standalone}>
    <AppHeader title="الإعدادات" onBack={onBack} />
    <ScrollView>
      <View style={styles.settingsCard}>
        <BrandMark />
        <Text style={styles.settingsTitle}>KHATEER AI</Text>
        <Text style={styles.sectionLabel}>محرك التعرف الصوتي</Text>
        {speechEngines.map(({ value, label }) => <Pressable
          key={value} accessibilityRole="radio" accessibilityState={{ checked: engine === value }}
          style={[styles.modalOption, styles.engineOption, engine === value && styles.selectedChoice]}
          onPress={() => onEngineChange(value)}
        ><Text style={styles.choiceText}>{engine === value ? '✓  ' : ''}{label}</Text></Pressable>)}
        {engine === 'qwen-live' && <Text style={styles.settingsText}>{liveTranslationModel}{'\n'}يتعرف على لغة الكلام تلقائيًا ويترجمها إلى اللغة المحددة في التطبيق.</Text>}
        {engine !== 'phone' && <Text style={styles.settingsText}>يُرسل الصوت إلى Alibaba Cloud أثناء تشغيل الميكروفون. يتطلب الإنترنت.</Text>}
        <Text style={styles.sectionLabel}>حجم خط المحادثة</Text>
        <View style={styles.conversationFontOptions} accessibilityRole="radiogroup">
          {fontOptions.map(({ id, label }) => <Pressable key={id} accessibilityRole="radio"
            accessibilityState={{ checked: font === id }} onPress={() => onFontChange(id)}
            style={[styles.modalOption, styles.conversationFontOption, font === id && styles.selectedChoice]}>
            <Text style={styles.choiceText}>{label}</Text>
          </Pressable>)}
        </View>
        <View style={styles.pinyinSetting}><Text style={styles.sectionLabel}>إظهار النطق الصيني (Pinyin)</Text><Switch accessibilityLabel="إظهار النطق الصيني" value={pinyin} onValueChange={onPinyin} /></View>
        <Text style={styles.settingsText}>حفظ الجلسات والمساعدين: Supabase</Text>
        <Text style={styles.settingsText}>الصور: ستتوفر لاحقاً</Text>
        <Pressable style={styles.actionChip} accessibilityRole="button" onPress={onManageData}><Text style={styles.actionChipText}>إدارة البيانات المحفوظة</Text></Pressable>
      </View>
    </ScrollView>
  </View>;
}
function SavedDataScreen({ deleting, onBack, onDelete }: { deleting: boolean; onBack: () => void; onDelete: () => void }) {
  return <View style={styles.standalone}>
    <AppHeader title="إدارة البيانات المحفوظة" onBack={onBack} />
    <Text style={styles.savedDataText}>يمكنك حذف سجل محادثات حسابك ومحتوى الجلسات. سيبقى حسابك والمساعدون المخصصون والإعدادات.</Text>
    <Pressable accessibilityRole="button" accessibilityState={{ disabled: deleting, busy: deleting }} disabled={deleting}
      style={styles.deleteAllButton} onPress={onDelete}>
      <Text style={styles.deleteAllText}>{deleting ? 'جارٍ التحقق من الحذف…' : 'حذف جميع المحادثات'}</Text>
    </Pressable>
  </View>;
}

function LanguagePicker({ value, onClose, onChoose }: { value: Language; onClose: () => void; onChoose: (v: Language) => void }) { return <View style={styles.modalBackdrop}><View style={styles.modalCard}><Text style={styles.sectionLabel}>اختر اللغة</Text>{(['ar-SA', 'zh-CN'] as Language[]).map((item) => <Pressable key={item} onPress={() => onChoose(item)} style={[styles.modalOption, value === item && styles.selectedChoice]}><Text style={styles.choiceText}>{languageName(item)}</Text></Pressable>)}<Pressable onPress={onClose} style={styles.modalOption}><Text style={styles.choiceText}>إلغاء</Text></Pressable></View></View>; }
function Field({ label, value, onChange, placeholder, multiline = false }: { label: string; value: string; onChange: (s: string) => void; placeholder: string; multiline?: boolean }) { return <View style={styles.fieldWrap}><Text style={styles.fieldLabel}>{label}</Text><TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor={C.muted} multiline={multiline} style={[styles.fieldInput, multiline && styles.multilineInput]} textAlign="right" textAlignVertical={multiline ? 'top' : 'center'} /></View>; }
function LanguageToggle({ value, onChange }: { value: Language; onChange: (l: Language) => void }) { return <View style={styles.languageToggle}>{(['zh-CN', 'ar-SA'] as Language[]).map((item) => <Pressable key={item} onPress={() => onChange(item)} style={[styles.languageToggleItem, value === item && styles.languageToggleActive]}><Text style={styles.languageLabel}>{languageName(item)}</Text></Pressable>)}</View>; }
function EmptyMessage({ text }: { text: string }) { return <View style={styles.empty}><Text style={styles.emptyText}>{text}</Text></View>; }

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: C.bg, paddingTop: Platform.OS === 'android' ? (NativeStatusBar.currentHeight ?? 24) : 0, paddingBottom: Platform.OS === 'android' ? 24 : 0 }, root: { flex: 1, backgroundColor: C.bg, alignItems: 'center', justifyContent: 'center' },
  frame: { flex: 1 }, scrollContent: { paddingHorizontal: 20, paddingBottom: 20 }, standalone: { flex: 1, paddingHorizontal: 20, paddingBottom: 16 },
  header: { minHeight: 72, paddingTop: 7, paddingBottom: 10 }, headerRow: { flexDirection: 'row', alignItems: 'center', gap: 12 }, headerTitle: { flex: 1, textAlign: 'right', color: C.pale, fontFamily: 'Cairo_700Bold', fontSize: 24, lineHeight: 38 }, headerSubtitle: { textAlign: 'right', color: C.muted, fontFamily: 'Cairo_400Regular', fontSize: 13, marginTop: -3 },
  brandMark: { width: 42, height: 34 }, homeHeader: { height: 60, justifyContent: 'center', alignItems: 'flex-start' }, homeBrand: { flexDirection: 'row', alignItems: 'center', gap: 9 }, homeBrandText: { color: C.pale, fontFamily: 'Cairo_700Bold', fontSize: 16, letterSpacing: 0.5 },
  back: { width: 38, height: 38, borderRadius: 13, backgroundColor: C.cardAlt, alignItems: 'center', justifyContent: 'center' }, backText: { color: C.amber, fontSize: 36, lineHeight: 40, marginTop: -6 },
  homeGrid: { marginTop: 2 }, cardGrid: { gap: 12, marginTop: 9 }, cardRow: { flexDirection: 'row', gap: 12 }, cardCell: { flex: 1, minWidth: 0 }, featureCard: { flex: 1, minHeight: 240, borderRadius: 29, backgroundColor: C.card, padding: 16, overflow: 'hidden' }, featureTitle: { textAlign: 'right', color: C.pale, fontFamily: 'Cairo_700Bold', fontSize: 16, lineHeight: 25 }, featureDesc: { textAlign: 'right', color: C.muted, fontFamily: 'Cairo_400Regular', fontSize: 14, lineHeight: 21, marginTop: 5, minHeight: 43 }, featureIcon: { flex: 1, alignItems: 'center', justifyContent: 'center', marginTop: 5 }, tileIllustration: { width: 100, height: 98 }, cardDisabled: { opacity: 0.56 }, helperText: { textAlign: 'center', color: C.muted, fontFamily: 'Cairo_400Regular', fontSize: 12, marginTop: 8 }, emojiAvatar: { flex: 1, alignItems: 'center', justifyContent: 'center', marginTop: 8 }, assistantIllustration: { width: 100, height: 110 }, avatarText: { fontSize: 52 }, addCard: { alignItems: 'stretch' }, plusIcon: { flex: 1, alignItems: 'center', justifyContent: 'center' }, plusCircle: { height: 72, width: 72, borderRadius: 36, borderWidth: 3, borderColor: C.disabled, alignItems: 'center', justifyContent: 'center' }, plusText: { color: C.disabled, fontSize: 48, lineHeight: 52, fontWeight: '200' },
  navWrap: { height: 84, paddingHorizontal: 14, paddingBottom: 6, flexDirection: 'row', alignItems: 'center', gap: 10 }, nav: { flex: 1, height: 62, borderRadius: 32, backgroundColor: C.card, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4 }, navItem: { flex: 1, height: 52, alignItems: 'center', justifyContent: 'center', borderRadius: 26, gap: 0 }, navActive: { backgroundColor: '#7d7d7d' }, navImage: { width: 27, height: 28 }, navLabel: { color: '#c28f41', fontSize: 10, lineHeight: 15, fontFamily: 'Cairo_600SemiBold' }, navActiveText: { color: C.amber }, navLive: { height: 60, width: 60, borderRadius: 30, backgroundColor: C.orange, alignItems: 'center', justifyContent: 'center' }, liveChatIcon: { width: 44, height: 43, alignItems: 'center', justifyContent: 'center' }, liveChatBubble: { width: 39, height: 32, borderWidth: 2, borderColor: '#fff', borderRadius: 19, alignItems: 'center', justifyContent: 'center' }, liveChatDots: { flexDirection: 'row', alignItems: 'center', gap: 4 }, liveChatDot: { width: 4, height: 4, borderRadius: 2, backgroundColor: '#fff' }, liveChatTail: { position: 'absolute', width: 10, height: 10, left: 4, bottom: 1, borderLeftWidth: 2, borderBottomWidth: 2, borderColor: '#fff', backgroundColor: C.orange, transform: [{ rotate: '-45deg' }] },
  historyRow: { minHeight: 68, backgroundColor: C.cardAlt, borderRadius: 35, marginTop: 15, paddingHorizontal: 17, flexDirection: 'row', alignItems: 'center', gap: 15 }, historyGlyph: { fontSize: 24, color: C.muted }, historyAvatar: { width: 34, height: 42, alignItems: 'center', justifyContent: 'center' }, historyTitle: { color: C.pale, textAlign: 'right', fontFamily: 'Cairo_700Bold', fontSize: 15 }, historyDate: { color: C.muted, textAlign: 'right', fontFamily: 'Cairo_400Regular', fontSize: 13 }, empty: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22 }, emptyText: { color: C.muted, textAlign: 'center', fontFamily: 'Cairo_400Regular', fontSize: 16, lineHeight: 25 },
  historyOptions: { width: 42, height: 48, alignItems: 'center', justifyContent: 'center' },
  historySession: { flex: 1, minHeight: 68, flexDirection: 'row', gap: 12, alignItems: 'center' },
  historyDetails: { flex: 1, minWidth: 0 },
  savedDataText: { color: C.pale, fontFamily: 'Cairo_400Regular', fontSize: 15, textAlign: 'right', lineHeight: 26, marginTop: 8 },
  deleteAllButton: { minHeight: 48, marginTop: 18, borderRadius: 14, paddingHorizontal: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: C.cardAlt },
  deleteAllText: { color: '#FF9B89', fontFamily: 'Cairo_700Bold', fontSize: 15, textAlign: 'center' },
  languageRow: { height: 52, flexDirection: 'row', alignItems: 'center', gap: 9, marginTop: 1, marginBottom: 10 }, languageButton: { flex: 1, height: 39, borderRadius: 13, backgroundColor: C.cardAlt, alignItems: 'center', justifyContent: 'center' }, languageLabel: { color: C.pale, fontFamily: 'Cairo_600SemiBold', fontSize: 15 }, swapButton: { width: 34, alignItems: 'center', justifyContent: 'center' }, swapGlyph: { color: C.pale, fontSize: 25 }, liveCard: { flex: 1, minHeight: 220, borderRadius: 28, backgroundColor: C.card, padding: 22 }, liveSource: { color: C.pale, fontFamily: 'Cairo_400Regular', fontSize: 22, lineHeight: 34, textAlign: 'right', marginTop: 7 }, liveTranslation: { color: C.amber, fontFamily: 'Cairo_600SemiBold', fontSize: 21, lineHeight: 34, textAlign: 'right', marginTop: 18 }, micHint: { color: C.muted, textAlign: 'center', fontFamily: 'Cairo_400Regular', fontSize: 12, minHeight: 22, marginTop: 7 }, micLarge: { width: 56, height: 56, borderRadius: 28, backgroundColor: C.amber, alignItems: 'center', justifyContent: 'center', alignSelf: 'center', marginBottom: 9 }, micListening: { backgroundColor: '#e97868' }, micLargeGlyph: { color: C.ink, fontSize: 24 },
  assistantSurface: { backgroundColor: '#303030', paddingHorizontal: 16 },
  assistantHeader: { minHeight: 54, flexDirection: 'row', gap: 10, alignItems: 'center', marginBottom: 6 },
  assistantHeaderText: { flex: 1 },
  assistantTitle: { color: '#F5F5F5', textAlign: 'right', fontFamily: 'Cairo_700Bold', fontSize: 19 },
  assistantSecondary: { color: '#B7B7B7', textAlign: 'right', fontFamily: 'Cairo_400Regular', fontSize: 12 },
  assistantScroll: { flex: 1, minHeight: 0 },
  assistantUtterance: { marginBottom: 9, gap: 3 },
  paragraphBoundary: { marginTop: 13, paddingTop: 7, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: '#55514C' },
  pinyinLine: { color: '#B7B7B7', writingDirection: 'ltr', textAlign: 'left', fontSize: 12, lineHeight: 18 },
  pinyinSetting: { alignSelf: 'stretch', flexDirection: 'row-reverse', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  highlightedSegment: { ...StyleSheet.absoluteFill, backgroundColor: '#FFBE6026', borderRadius: 5 },
  assistantOriginal: { color: '#FFBE60', fontSize: 14, lineHeight: 22 },
  assistantPartial: { color: '#C5995B' },
  assistantSegmentTranslation: { color: '#F5F5F5', fontSize: 18, lineHeight: 28 },
  assistantArabic: { textAlign: 'right', writingDirection: 'rtl', fontFamily: 'Cairo_400Regular' },
  assistantChinese: { textAlign: 'left', writingDirection: 'ltr' },
  assistantTurn: { marginBottom: 16 },
  chatText: { color: '#F5F5F5', textAlign: 'right', fontFamily: 'Cairo_400Regular', fontSize: 16, lineHeight: 26 },
  userQuestion: { color: '#FFD394', fontFamily: 'Cairo_600SemiBold' },
  assistantWaiting: { color: '#B7B7B7' },
  chatScrollContent: { flexGrow: 1, justifyContent: 'flex-end', paddingBottom: 12 },
  sourceIconButton: { alignSelf: 'flex-end', width: 36, height: 35, alignItems: 'center', justifyContent: 'center' },
  sourceChoice: { flexDirection: 'row-reverse', alignItems: 'center', gap: 10, minHeight: 50, paddingVertical: 7, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: '#66615e' },
  sourceChoiceText: { flex: 1, minWidth: 0 },
  copyNotice: { position: 'absolute', bottom: 80, alignSelf: 'center', paddingVertical: 7, paddingHorizontal: 16, borderRadius: 16, backgroundColor: '#484848' },
  conversationFontOptions: { flexDirection: 'row-reverse', flexWrap: 'wrap', alignSelf: 'stretch', gap: 7 },
  conversationFontOption: { minWidth: '46%', flexGrow: 1, alignItems: 'center', borderWidth: 2, borderColor: 'transparent' },
  assistantSourceChip: { alignSelf: 'flex-end', maxWidth: '100%', paddingVertical: 4 },
  assistantSourceText: { color: C.amber, textAlign: 'right', fontFamily: 'Cairo_600SemiBold', fontSize: 12 },
  highlightsBackdrop: { flex: 1, justifyContent: 'center', backgroundColor: '#0009', padding: 18 },
  highlightsCard: { maxHeight: '82%', backgroundColor: C.cardAlt, borderRadius: 24, padding: 15 },
  highlightsScroll: { flexGrow: 0, flexShrink: 1 },
  sectionLabel: { color: C.amber, textAlign: 'right', fontFamily: 'Cairo_600SemiBold', fontSize: 14, marginBottom: 8 },
  micSmallGlyph: { color: C.ink, fontSize: 22 },
  actionRow: { flexDirection: 'row', gap: 9, marginTop: 5 },
  actionChip: { flex: 1, minHeight: 37, borderRadius: 13, backgroundColor: '#454241', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8 },
  actionChipText: { color: C.pale, fontFamily: 'Cairo_600SemiBold', fontSize: 12, textAlign: 'center' },
  composer: { minHeight: 50, borderRadius: 24, backgroundColor: '#3D3D3D', borderWidth: StyleSheet.hairlineWidth, borderColor: '#65615C', flexDirection: 'row', alignItems: 'flex-end', paddingHorizontal: 6, paddingVertical: 4, marginTop: 7 },
  dictationComposer: { alignItems: 'center', gap: 8 },
  dictationCancel: { width: 40, height: 40, justifyContent: 'center', alignItems: 'center' },
  dictationCancelGlyph: { color: C.pale, fontSize: 27, lineHeight: 31 },
  dictationConfirmGlyph: { color: C.ink, fontSize: 20, fontWeight: '700' },
  dictationStatus: { flex: 1, textAlign: 'center', color: C.pale, fontSize: 12, fontFamily: 'Cairo_400Regular' },
  dictationWave: { flex: 1, minWidth: 0, height: 30, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly' },
  dictationBar: { width: 3, borderRadius: 2, backgroundColor: C.amber },
  composerInput: { flex: 1, color: C.pale, textAlign: 'right', writingDirection: 'rtl', paddingHorizontal: 11, paddingTop: 6, paddingBottom: 6, fontFamily: 'Cairo_400Regular', fontSize: 14, lineHeight: 22 },
  sendCircle: { width: 40, height: 40, borderRadius: 20, backgroundColor: C.amber, alignItems: 'center', justifyContent: 'center' },
  sendDisabled: { opacity: 0.42 },
  errorText: { color: '#ff8d7b', fontSize: 12, textAlign: 'right', fontFamily: 'Cairo_400Regular' },
  textCard: { flex: 1, borderRadius: 28, backgroundColor: C.card, padding: 18 }, textInput: { flex: 1, color: C.pale, textAlign: 'right', fontFamily: 'Cairo_400Regular', fontSize: 20, lineHeight: 32 }, textMic: { width: 42, height: 42, borderRadius: 21, backgroundColor: C.amber, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start' }, textResult: { maxHeight: 180, backgroundColor: C.cardAlt, borderRadius: 18, padding: 14, marginTop: 10 }, primaryButton: { backgroundColor: C.amber, borderRadius: 15, minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 13 }, primaryText: { color: C.ink, fontFamily: 'Cairo_700Bold', fontSize: 16 },
  formContent: { paddingBottom: 18 }, fieldWrap: { marginBottom: 15 }, fieldLabel: { color: C.pale, fontFamily: 'Cairo_700Bold', fontSize: 15, textAlign: 'right', marginBottom: 5 }, fieldInput: { minHeight: 48, borderRadius: 14, borderWidth: 1, borderColor: '#6b6663', backgroundColor: C.cardAlt, paddingHorizontal: 14, color: C.pale, fontFamily: 'Cairo_400Regular', fontSize: 15 }, multilineInput: { minHeight: 94, paddingTop: 12 }, assistantChoices: { gap: 9, paddingBottom: 15 }, assistantChoice: { backgroundColor: C.cardAlt, borderRadius: 14, borderWidth: 1, borderColor: '#66615e', paddingHorizontal: 12, paddingVertical: 10 }, selectedChoice: { borderColor: C.amber, borderWidth: 2 }, choiceText: { color: C.pale, fontFamily: 'Cairo_600SemiBold', fontSize: 14, textAlign: 'right' }, languageToggle: { flexDirection: 'row', gap: 10, marginBottom: 14 }, languageToggleItem: { flex: 1, minHeight: 43, borderRadius: 13, backgroundColor: C.cardAlt, alignItems: 'center', justifyContent: 'center', borderColor: '#66615e', borderWidth: 1 }, languageToggleActive: { borderColor: C.amber, borderWidth: 2 }, focusRow: { flexDirection: 'row', justifyContent: 'flex-start', gap: 9, marginBottom: 8 }, focusChip: { borderRadius: 12, borderWidth: 1, borderColor: '#6b6663', paddingHorizontal: 13, paddingVertical: 7 }, focusWrap: { flexWrap: 'wrap' }, focusOption: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%', gap: 4 }, focusLabelChip: { flexShrink: 1 }, focusSelected: { backgroundColor: C.cardAlt, borderColor: C.amber }, focusText: { color: C.pale, fontFamily: 'Cairo_400Regular', fontSize: 13 },
  engineOption: { alignSelf: 'stretch' }, settingsCard: { alignItems: 'center', backgroundColor: C.card, borderRadius: 24, padding: 25, gap: 14, marginTop: 18 }, settingsTitle: { color: C.pale, fontFamily: 'Cairo_700Bold', fontSize: 24 }, settingsText: { color: C.muted, textAlign: 'center', fontFamily: 'Cairo_400Regular', fontSize: 14 }, modalBackdrop: { ...StyleSheet.absoluteFill, backgroundColor: '#0009', justifyContent: 'flex-end', zIndex: 9 }, modalCard: { backgroundColor: C.cardAlt, borderTopLeftRadius: 24, borderTopRightRadius: 24, padding: 22, gap: 9, paddingBottom: 36 }, modalOption: { padding: 14, backgroundColor: C.card, borderRadius: 13 }, warning: { backgroundColor: '#5b4037', paddingHorizontal: 12, paddingVertical: 7 }, warningText: { textAlign: 'right', color: '#ffcf9f', fontFamily: 'Cairo_400Regular', fontSize: 11 },
});
