import { StatusBar } from 'expo-status-bar';
import { requestRecordingPermissionsAsync, useAudioStream } from 'expo-audio';
import { File } from 'expo-file-system';
import { Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold, useFonts } from '@expo-google-fonts/cairo';
import { Alert, Image, Share, TextInput } from 'react-native';
import { useRef, useState } from 'react';
import { I18nManager, Pressable, StyleSheet, Text, View } from 'react-native';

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

const asrEndpoint = process.env.EXPO_PUBLIC_ASR_URL ?? 'http://10.0.2.2:3000/asr';
const assistantEndpoint = asrEndpoint.replace(/\/asr(?:\?.*)?$/, '/assistant');
const recordingChunkSeconds = 15;

export default function App() {
  const [fontsLoaded] = useFonts({ Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold });
  const { stream } = useAudioStream({ sampleRate: 16000, channels: 1, encoding: 'int16' });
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
  const chunkTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const rotationRef = useRef<Promise<void> | null>(null);
  const transcriptionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingTranscriptionsRef = useRef(0);

  const queueTranscription = (uri: string) => {
    pendingTranscriptionsRef.current += 1;
    setTranscribing(true);
    const transcription = transcriptionQueueRef.current.then(async () => {
      const upload = new FormData();
      upload.append('file', new File(uri), 'khateer-conversation.wav');
      const response = await fetch(asrEndpoint, { method: 'POST', body: upload });
      const result = await response.json() as { text?: string; error?: string };
      if (!response.ok) throw new Error(result.error ?? 'تعذّر الاتصال بخدمة تحويل الصوت إلى نص.');
      const recognizedText = result.text?.trim();
      if (!recognizedText) throw new Error('لم يتضح الكلام في التسجيل. جرّب التحدث بوضوح ثم أعد التسجيل.');
      const nextTranscript = transcriptRef.current ? `${transcriptRef.current}\n${recognizedText}` : recognizedText;
      transcriptRef.current = nextTranscript;
      try {
        const assistantResponse = await fetch(assistantEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ mode: 'interpret', text: recognizedText, transcript: nextTranscript.slice(-8000) }),
        });
        const interpretation = await assistantResponse.json() as { translation?: string; explanation?: string; error?: string };
        if (!assistantResponse.ok) throw new Error(interpretation.error ?? 'تعذّر شرح هذا الجزء.');
        const translated = interpretation.translation?.trim();
        if (translated) {
          const nextTranslation = translationRef.current ? `${translationRef.current}\n${translated}` : translated;
          translationRef.current = nextTranslation;
          setTranslation(nextTranslation);
        }
        if (interpretation.explanation?.trim()) setAssistantText(interpretation.explanation.trim());
      } catch (error) {
        setAssistantText(error instanceof Error ? error.message : 'تعذّر شرح هذا الجزء.');
      }
    });

    transcriptionQueueRef.current = transcription.then(() => undefined, () => undefined);
    void transcription.then(
      () => undefined,
      (error: unknown) => {
        const message = error instanceof Error && error.message.includes('Network request failed')
          ? 'تعذّر الوصول إلى خادم التحويل. شغّل وسيط DeepSeek وتأكد من إعداد عنوانه.'
          : error instanceof Error ? error.message : 'تعذّر تحويل هذا التسجيل إلى نص.';
        Alert.alert('تعذّر تحويل الصوت إلى نص', message);
      },
    ).finally(() => {
      pendingTranscriptionsRef.current = Math.max(0, pendingTranscriptionsRef.current - 1);
      setTranscribing(pendingTranscriptionsRef.current > 0);
    });
    return transcription;
  };

  const rotateAudioChunk = () => {
    if (rotationRef.current) return rotationRef.current;

    const rotation = (async () => {
      try {
        const audio = await stream.stopFileRecordingAsync();
        if (recordingRef.current) {
          await stream.startFileRecordingAsync({ format: 'wav' });
        } else {
          stream.stop();
        }
        if (audio.size > 44) void queueTranscription(audio.uri);
      } catch {
        recordingRef.current = false;
        setRecording(false);
        if (chunkTimerRef.current) clearInterval(chunkTimerRef.current);
        chunkTimerRef.current = null;
        stream.stop();
        Alert.alert('تعذّر حفظ التسجيل', 'أوقف التسجيل وأعد المحاولة.');
      }
    })();

    rotationRef.current = rotation.finally(() => {
      rotationRef.current = null;
    });
    return rotationRef.current;
  };

  const toggleRecording = async () => {
    if (recording) {
      recordingRef.current = false;
      setRecording(false);
      if (chunkTimerRef.current) clearInterval(chunkTimerRef.current);
      chunkTimerRef.current = null;
      try {
        if (rotationRef.current) await rotationRef.current;
        if (stream.isStreaming) {
          const audio = await stream.stopFileRecordingAsync();
          stream.stop();
          if (audio.size > 44) void queueTranscription(audio.uri);
        }
        await transcriptionQueueRef.current;
      } catch {
        stream.stop();
        Alert.alert('تعذّر إنهاء التسجيل', 'تحقّق من إذن الميكروفون وحاول مرة أخرى.');
      } finally {
        setTranscribing(pendingTranscriptionsRef.current > 0);
      }
      return;
    }
    try {
      const healthEndpoint = asrEndpoint.replace(/\/asr(?:\?.*)?$/, '/health');
      const healthResponse = await fetch(healthEndpoint);
      const health = await healthResponse.json() as { deepSeekKeyConfigured?: boolean };
      if (!healthResponse.ok || !health.deepSeekKeyConfigured) {
        Alert.alert('إعداد مفتاح DeepSeek', 'أضف DEEPSEEK_API_KEY في ملف .env بجانب package.json، ثم أعد تشغيل خادم API.');
        return;
      }
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('إذن الميكروفون مطلوب', 'اسمح لـ KHATEER AI باستخدام الميكروفون لتحويل الكلام إلى نص.');
        return;
      }
      await stream.start();
      await stream.startFileRecordingAsync({ format: 'wav' });
      recordingRef.current = true;
      setRecording(true);
      chunkTimerRef.current = setInterval(() => {
        if (recordingRef.current && !rotationRef.current) void rotateAudioChunk();
      }, recordingChunkSeconds * 1000);
    } catch {
      recordingRef.current = false;
      stream.stop();
      setRecording(false);
      Alert.alert('تعذّر بدء التسجيل', 'تحقّق من إذن الميكروفون ثم حاول مرة أخرى.');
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
      const response = await fetch(assistantEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'question', question, transcript: transcriptRef.current, history }),
      });
      const result = await response.json() as { answer?: string; error?: string };
      if (!response.ok) throw new Error(result.error ?? 'تعذّر إرسال السؤال إلى المساعد.');
      const answer = result.answer?.trim() ?? '';
      setAssistantText(answer);
      setAssistantHistory([...history, { role: 'assistant', content: answer }]);
    } catch (error) {
      const message = error instanceof Error && error.message.includes('Network request failed')
        ? 'تعذّر الوصول إلى المساعد. تأكد أن الكمبيوتر والهاتف على الشبكة نفسها وأن خادم API يعمل.'
        : error instanceof Error ? error.message : 'تعذّر إرسال السؤال إلى المساعد.';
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
      const response = await fetch(assistantEndpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ mode: 'summary', transcript: transcriptRef.current }),
      });
      const result = await response.json() as { answer?: string; error?: string };
      if (!response.ok) throw new Error(result.error ?? 'تعذّر تلخيص المحادثة.');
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
          <Text style={styles.body}>{transcribing ? 'جارٍ تحويل التسجيل وترجمته...' : translation || 'الترجمة العربية ستظهر هنا بعد بدء التسجيل.'}</Text>
          <Pressable onPress={toggleRecording} accessibilityRole="button" accessibilityLabel={recording ? 'إيقاف التسجيل والتحويل إلى نص' : transcribing ? 'جارٍ تحويل التسجيل' : 'بدء التسجيل'} style={[styles.mic, recording && styles.micActive]}>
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
