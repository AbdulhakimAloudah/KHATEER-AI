import { StatusBar } from 'expo-status-bar';
import { requestRecordingPermissionsAsync, useAudioStream } from 'expo-audio';
import { Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold, useFonts } from '@expo-google-fonts/cairo';
import { Alert, Image, Share, TextInput } from 'react-native';
import { useEffect, useRef, useState } from 'react';
import { I18nManager, Pressable, StyleSheet, Text, View } from 'react-native';
import { SpeechRecognitionTestScreen } from './SpeechRecognitionTestScreen';
import { callAssistant, createAsrSocket, encodeBase64, ensureSupabaseSession } from './lib/cloud';

I18nManager.allowRTL(true);
I18nManager.forceRTL(false);

const colors = {
  background: '#323232',
  surface: '#595151',
  badge: '#3f3c37',
  text: '#f8f6f2',
  muted: '#bdb9b4',
  amber: '#ffbe58',
  separator: '#615c58',
};

const reconnectLimit = 5;
const sessionRotateDelayMs = 110_000;

export default function App() {
  if (process.env.EXPO_PUBLIC_SPEECH_TEST === '1') {
    return <SpeechRecognitionTestScreen />;
  }
  return <KhateerApp />;
}

function KhateerApp() {
  const [fontsLoaded] = useFonts({ Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold });
  const [partialText, setPartialText] = useState('');
  const partialTextRef = useRef('');
  const [connecting, setConnecting] = useState(false);
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [translation, setTranslation] = useState('');
  const [assistantText, setAssistantText] = useState('');
  const [questionText, setQuestionText] = useState('');
  const [assistantBusy, setAssistantBusy] = useState(false);
  const [assistantHistory, setAssistantHistory] = useState<{ role: 'user' | 'assistant'; content: string }[]>([]);
  const transcriptRef = useRef('');
  const translationRef = useRef('');
  const recordingRef = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  const socketReadyRef = useRef(false);
  const sessionSampleRateRef = useRef(16000);
  const stoppingRef = useRef(false);
  const connectingRef = useRef(false);
  const reconnectCountRef = useRef(0);
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finishSessionRef = useRef<(() => void) | null>(null);
  const eventSequenceRef = useRef(0);
  const translationQueueRef = useRef<Promise<void>>(Promise.resolve());

  const sendAudioBuffer = (buffer: { data: ArrayBuffer; sampleRate: number }) => {
    const socket = socketRef.current;
    if (!recordingRef.current || !socketReadyRef.current || socket?.readyState !== WebSocket.OPEN) return;
    if (buffer.sampleRate !== 8000 && buffer.sampleRate !== 16000) return;
    if (buffer.sampleRate !== sessionSampleRateRef.current) return;
    if (socket.bufferedAmount > 1_000_000) return;
    socket.send(JSON.stringify({
      type: 'input_audio_buffer.append',
      event_id: `khateer_${Date.now()}_${eventSequenceRef.current++}`,
      audio: encodeBase64(buffer.data),
    }));
  };

  const { stream } = useAudioStream({
    sampleRate: 16000,
    channels: 1,
    encoding: 'int16',
    onBuffer: sendAudioBuffer,
  });

  const processRecognizedText = (recognizedText: string) => {
    const text = recognizedText.trim();
    if (!text) return;
    const nextTranscript = transcriptRef.current ? `${transcriptRef.current}\n${text}` : text;
    transcriptRef.current = nextTranscript;
    setTranscribing(true);
    const translationRequest = translationQueueRef.current.then(async () => {
      const result = await callAssistant<{ translation?: string; explanation?: string }>({
        mode: 'interpret',
        text,
        transcript: nextTranscript.slice(-8000),
      });
      const translated = result.translation?.trim();
      if (translated) {
        translationRef.current = translationRef.current ? `${translationRef.current}\n${translated}` : translated;
        setTranslation(translationRef.current);
      }
      if (result.explanation?.trim()) setAssistantText(result.explanation.trim());
      if (partialTextRef.current === text) {
        partialTextRef.current = '';
        setPartialText('');
      }
    });
    translationQueueRef.current = translationRequest.then(() => undefined, () => undefined);
    void translationRequest.catch((error: unknown) => {
      setAssistantText(error instanceof Error ? error.message : 'تعذّرت ترجمة هذا الجزء.');
    }).finally(() => setTranscribing(false));
  };

  const handleRecognitionEvent = (message: Record<string, any>) => {
    if (message.type === 'conversation.item.input_audio_transcription.text') {
      const draft = `${message.text ?? ''}${message.stash ?? ''}`.trim();
      partialTextRef.current = draft;
      setPartialText(draft);
      return;
    }
    if (message.type === 'conversation.item.input_audio_transcription.completed') {
      const text = typeof message.transcript === 'string' ? message.transcript.trim() : '';
      if (text) {
        partialTextRef.current = text;
        setPartialText(text);
        processRecognizedText(text);
      }
      return;
    }
    if (message.type === 'session.finished') finishSessionRef.current?.();
    if (message.type === 'khateer.session.rotate') {
      socketReadyRef.current = false;
      setAssistantText('جارٍ إعادة الاتصال بخدمة التعرف الصوتي…');
    }
    if (message.type === 'error') {
      const detail = message.error?.message;
      setAssistantText(typeof detail === 'string' ? detail : 'تعذّر الاتصال بخدمة التعرف الصوتي.');
    }
  };

  const connectRecognition = async () => {
    if (connectingRef.current) return;
    connectingRef.current = true;
    try {
      const session = await ensureSupabaseSession();
      if (!session?.access_token) throw new Error('تعذّر الحصول على جلسة اتصال آمنة.');
      const socket = createAsrSocket(session.access_token);
      socketRef.current = socket;
      socketReadyRef.current = false;

      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            reject(new Error('انتهت مهلة الاتصال بخدمة Qwen.'));
            socket.close();
          }
        }, 20_000);
        socket.onopen = () => {
          socket.send(JSON.stringify({
            type: 'session.update',
            event_id: `khateer_session_${Date.now()}`,
            session: {
              modalities: ['text'],
              input_audio_format: 'pcm',
              sample_rate: sessionSampleRateRef.current,
              turn_detection: { type: 'server_vad', threshold: 0.2, silence_duration_ms: 400 },
            },
          }));
        };
        socket.onmessage = (event) => {
          let message: Record<string, any>;
          try { message = JSON.parse(String(event.data)) as Record<string, any>; } catch { return; }
          handleRecognitionEvent(message);
          if (message.type === 'session.updated' && !settled) {
            settled = true;
            clearTimeout(timeout);
            resolve();
          }
          if (message.type === 'error' && !settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error(message.error?.message ?? 'رفضت خدمة Qwen إعداد الجلسة.'));
          }
        };
        socket.onerror = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error('تعذّر فتح اتصال التعرف الصوتي عبر الإنترنت.'));
          }
        };
        socket.onclose = () => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            reject(new Error('أُغلق اتصال التعرف الصوتي قبل بدء الجلسة.'));
          }
          if (socketRef.current === socket) socketRef.current = null;
          socketReadyRef.current = false;
          if (recordingRef.current && !stoppingRef.current) scheduleReconnect();
        };
      });
      if (socketRef.current !== socket || socket.readyState !== WebSocket.OPEN) {
        throw new Error('انقطع اتصال التعرف الصوتي.');
      }
      socketReadyRef.current = true;
    } finally {
      connectingRef.current = false;
    }
  };

  const scheduleReconnect = () => {
    if (reconnectTimerRef.current || stoppingRef.current || !recordingRef.current) return;
    reconnectTimerRef.current = setTimeout(() => {
      reconnectTimerRef.current = null;
      void connectRecognition().then(() => {
        reconnectCountRef.current = 0;
        if (recordingRef.current) setAssistantText('عاد الاتصال. تابع الحديث.');
      }).catch((error: unknown) => {
        reconnectCountRef.current += 1;
        if (reconnectCountRef.current >= reconnectLimit) {
          recordingRef.current = false;
          stoppingRef.current = false;
          setRecording(false);
          stream.stop();
          Alert.alert('انقطع الاتصال', 'تعذّر إعادة الاتصال بخدمة التعرف. تحقّق من الإنترنت ثم ابدأ من جديد.');
          return;
        }
        setAssistantText(error instanceof Error ? error.message : 'جارٍ استعادة الاتصال…');
        scheduleReconnect();
      });
    }, 700);
  };

  const toggleRecording = async () => {
    if (recordingRef.current) {
      if (stoppingRef.current) return;
      stoppingRef.current = true;
      recordingRef.current = false;
      setRecording(false);
      if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
      stream.stop();
      const socket = socketRef.current;
      if (socket?.readyState === WebSocket.OPEN && socketReadyRef.current) {
        await Promise.race([
          new Promise<void>((resolve) => {
            finishSessionRef.current = resolve;
            socket.send(JSON.stringify({ type: 'session.finish', event_id: `khateer_finish_${Date.now()}` }));
          }),
          new Promise<void>((resolve) => setTimeout(resolve, 3500)),
        ]);
      }
      socketRef.current?.close();
      socketRef.current = null;
      socketReadyRef.current = false;
      finishSessionRef.current = null;
      stoppingRef.current = false;
      return;
    }

    if (connectingRef.current) return;
    setConnecting(true);
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('إذن الميكروفون مطلوب', 'اسمح لـ KHATEER AI باستخدام الميكروفون لتحويل الكلام إلى نص.');
        return;
      }
      await ensureSupabaseSession();
      await stream.start();
      sessionSampleRateRef.current = stream.sampleRate;
      if (stream.sampleRate !== 8000 && stream.sampleRate !== 16000) {
        stream.stop();
        throw new Error(`معدل تسجيل الجهاز ${stream.sampleRate}Hz غير مدعوم حالياً.`);
      }
      await connectRecognition();
      recordingRef.current = true;
      setRecording(true);
    } catch (error) {
      recordingRef.current = false;
      stream.stop();
      socketRef.current?.close();
      socketRef.current = null;
      socketReadyRef.current = false;
      Alert.alert('تعذّر بدء الترجمة الفورية', error instanceof Error ? error.message : 'تحقّق من الإنترنت وحاول مرة أخرى.');
    } finally {
      setConnecting(false);
    }
  };

  const askAssistant = async () => {
    const question = questionText.trim();
    if (!question) return;
    if (!transcriptRef.current) {
      Alert.alert('لا توجد محادثة بعد', 'ابدأ التسجيل أولاً حتى أتمكن من الإجابة من سياق الحديث.');
      return;
    }
    const history = [...assistantHistory, { role: 'user' as const, content: question }];
    setAssistantHistory(history);
    setQuestionText('');
    setAssistantBusy(true);
    try {
      const result = await callAssistant<{ answer?: string }>({ mode: 'question', question, transcript: transcriptRef.current, history });
      const answer = result.answer?.trim() ?? '';
      setAssistantText(answer);
      setAssistantHistory([...history, { role: 'assistant', content: answer }]);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'تعذّر إرسال السؤال إلى المساعد.';
      setAssistantText(message);
      Alert.alert('تعذّر سؤال المساعد', message);
    } finally {
      setAssistantBusy(false);
    }
  };

  const summarizeConversation = async () => {
    if (!transcriptRef.current) {
      Alert.alert('لا توجد محادثة بعد', 'سجّل جزءاً من الحديث أولاً ثم اطلب تلخيصه.');
      return;
    }
    setAssistantBusy(true);
    try {
      const result = await callAssistant<{ answer?: string }>({ mode: 'summary', transcript: transcriptRef.current });
      setAssistantText(result.answer?.trim() ?? 'لم يرجع المساعد ملخصاً.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'تعذّر تلخيص المحادثة.';
      setAssistantText(message);
      Alert.alert('تعذّر تلخيص المحادثة', message);
    } finally {
      setAssistantBusy(false);
    }
  };

  const shareConversation = async () => {
    if (!transcriptRef.current) {
      Alert.alert('لا توجد محادثة بعد', 'سجّل الحديث أولاً قبل مشاركته.');
      return;
    }
    const message = [
      'KHATEER AI — ملخص المحادثة',
      `النص الأصلي:\n${transcriptRef.current}`,
      translationRef.current ? `الترجمة:\n${translationRef.current}` : '',
      assistantText ? `شرح المساعد:\n${assistantText}` : '',
    ].filter(Boolean).join('\n\n');
    await Share.share({ message });
  };

  useEffect(() => () => {
    recordingRef.current = false;
    stream.stop();
    socketRef.current?.close();
    if (reconnectTimerRef.current) clearTimeout(reconnectTimerRef.current);
  }, [stream]);

  if (!fontsLoaded) return null;

  return (
    <View style={styles.root}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View style={styles.headingRow}>
          <View style={styles.badge}><Image source={require('./assets/back.png')} style={{ width: 21, height: 21 }} /></View>
          <Text style={styles.title}>ترجمة مع مساعد</Text>
        </View>
        <Text style={styles.subtitle}>تواصل بلغتك، وافهم أكثر</Text>
      </View>

      <View style={styles.content}>
        <View style={styles.translationCard}>
          <Text style={styles.body}>{partialText || translation || (transcribing ? 'جارٍ ترجمة الكلام…' : recording ? 'جارٍ الاستماع…' : 'الترجمة العربية ستظهر هنا بعد بدء التسجيل.')}</Text>
          <Pressable onPress={toggleRecording} disabled={connecting} accessibilityRole="button" accessibilityLabel={recording ? 'إيقاف التسجيل والتحويل إلى نص' : connecting ? 'جارٍ الاتصال بخدمة الترجمة' : 'بدء التسجيل'} style={[styles.mic, recording && styles.micActive, connecting && { opacity: 0.7 }]}>
            {recording ? <Text style={styles.micGlyph}>■</Text> : <Image source={require('./assets/equal.png')} style={{ width: 27, height: 27 }} />}
          </Pressable>
        </View>
        <View style={styles.divider}>
          <View style={styles.rule} /><Image source={require('./assets/mail.png')} style={{ width: 20, height: 20 }} /><View style={styles.rule} />
        </View>
        <View style={styles.assistantCard}>
          <Text style={styles.body}>{assistantBusy ? 'جارٍ تحليل المحادثة...' : assistantText || 'سيشرح المساعد المقصود ويجيب عن أسئلتك حول المحادثة.'}</Text>
        </View>
      </View>

      <View style={styles.actions}>
        <Pressable onPress={shareConversation} style={styles.action}><Text style={styles.actionText}>إرسال للإيميل</Text><Image source={require('./assets/summary.png')} style={{ width: 15, height: 15 }} /></Pressable>
        <Pressable onPress={summarizeConversation} disabled={assistantBusy} style={styles.action}><Text style={styles.actionText}>أهم النقاط السابقة</Text><Image source={require('./assets/send.png')} style={{ width: 15, height: 15 }} /></Pressable>
      </View>
      <View style={styles.composer}>
        <Image source={require('./assets/clip.png')} style={{ width: 23, height: 23 }} />
        <TextInput
          value={questionText}
          onChangeText={setQuestionText}
          onSubmitEditing={askAssistant}
          editable={!assistantBusy}
          returnKeyType="send"
          placeholder="اكتب رسالتك هنا…"
          placeholderTextColor="#d1cdca"
          style={styles.placeholder}
          accessibilityLabel="اسأل المساعد عن المحادثة"
        />
        <Pressable onPress={askAssistant} disabled={assistantBusy} accessibilityRole="button" accessibilityLabel="إرسال الرسالة" style={styles.send}><Image source={require('./assets/send.png')} style={{ width: 23, height: 23 }} /></Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background, paddingHorizontal: 20, paddingTop: 28, paddingBottom: 24 },
  header: { height: 61, gap: 3 },
  headingRow: { height: 39, flexDirection: 'row', alignItems: 'center', gap: 12 },
  badge: { width: 36, height: 36, borderRadius: 12, backgroundColor: colors.badge, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, color: colors.text, fontSize: 25, lineHeight: 39, fontFamily: 'Cairo_700Bold', textAlign: 'right' },
  subtitle: { color: colors.muted, fontSize: 12, lineHeight: 19, fontFamily: 'Cairo_400Regular', textAlign: 'right' },
  content: { flex: 1, marginTop: 22, gap: 12 },
  translationCard: { flex: 1, minHeight: 0, backgroundColor: colors.surface, borderRadius: 28, paddingHorizontal: 22, paddingTop: 20, paddingBottom: 18, justifyContent: 'space-between' },
  assistantCard: { flex: 1, minHeight: 0, backgroundColor: colors.surface, borderRadius: 28, paddingHorizontal: 22, paddingVertical: 20 },
  body: { color: colors.text, fontSize: 16, lineHeight: 26, fontFamily: 'Cairo_400Regular', textAlign: 'right' },
  mic: { alignSelf: 'center', width: 50, height: 50, borderRadius: 25, backgroundColor: colors.amber, alignItems: 'center', justifyContent: 'center' },
  micActive: { backgroundColor: '#ee7867' },
  micGlyph: { color: '#3b3020', fontSize: 18 },
  divider: { height: 20, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rule: { flex: 1, height: 1, backgroundColor: colors.separator },
  actions: { flexDirection: 'row', gap: 10, marginTop: 22 },
  action: { flex: 1, height: 38, borderRadius: 12, backgroundColor: '#454241', alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 6 },
  actionText: { color: '#ece5dc', fontSize: 11, fontFamily: 'Cairo_600SemiBold' },
  composer: { height: 60, marginTop: 12, borderRadius: 27, backgroundColor: '#545454', paddingLeft: 16, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
  placeholder: { color: colors.text, fontSize: 13, fontFamily: 'Cairo_400Regular', flex: 1, textAlign: 'right', paddingVertical: 0 },
  send: { height: 44, width: 44, borderRadius: 22, backgroundColor: colors.amber, alignItems: 'center', justifyContent: 'center' },
});
