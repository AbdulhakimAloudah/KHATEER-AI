import { StatusBar } from 'expo-status-bar';
import { requestRecordingPermissionsAsync, useAudioStream } from 'expo-audio';
import { File } from 'expo-file-system';
import { Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold, useFonts } from '@expo-google-fonts/cairo';
import { Alert, Image } from 'react-native';
import { useState } from 'react';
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

export default function App() {
  const [fontsLoaded] = useFonts({ Cairo_400Regular, Cairo_600SemiBold, Cairo_700Bold });
  const { stream } = useAudioStream({ sampleRate: 16000, channels: 1, encoding: 'int16' });
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [transcript, setTranscript] = useState('النص المترجم هنا ....');

  const toggleRecording = async () => {
    if (recording) {
      setRecording(false);
      setTranscribing(true);
      try {
        const audio = await stream.stopFileRecordingAsync();
        stream.stop();
        const upload = new FormData();
        upload.append('file', new File(audio.uri), 'khateer-conversation.wav');
        const endpoint = process.env.EXPO_PUBLIC_ASR_URL ?? 'http://10.0.2.2:3000/asr';
        const response = await fetch(endpoint, { method: 'POST', body: upload });
        const result = await response.json() as { text?: string; error?: string };
        if (!response.ok) throw new Error(result.error ?? 'تعذّر الاتصال بخدمة تحويل الصوت إلى نص.');
        const recognizedText = result.text?.trim();
        if (!recognizedText) throw new Error('لم يتضح الكلام في التسجيل. جرّب التحدث بوضوح ثم أعد التسجيل.');
        setTranscript((current) => current === 'النص المترجم هنا ....' ? recognizedText : `${current}\n${recognizedText}`);
      } catch (error) {
        const message = error instanceof Error && error.message.includes('Network request failed')
          ? 'تعذّر الوصول إلى خادم التحويل. شغّل وسيط DeepSeek وتأكد من إعداد عنوانه.'
          : error instanceof Error ? error.message : 'تعذّر تحويل هذا التسجيل إلى نص.';
        Alert.alert('تعذّر تحويل الصوت إلى نص', message);
      } finally {
        setTranscribing(false);
      }
      return;
    }
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        Alert.alert('إذن الميكروفون مطلوب', 'اسمح لـ KHATEER AI باستخدام الميكروفون لتحويل الكلام إلى نص.');
        return;
      }
      await stream.start();
      await stream.startFileRecordingAsync({ format: 'wav' });
      setRecording(true);
    } catch {
      stream.stop();
      setRecording(false);
      Alert.alert('تعذّر بدء التسجيل', 'تحقّق من إذن الميكروفون ثم حاول مرة أخرى.');
    }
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
          <Text style={styles.body}>{transcribing ? 'جارٍ تحويل التسجيل إلى نص...' : transcript}</Text>
          <Pressable disabled={transcribing} onPress={toggleRecording} accessibilityRole="button" accessibilityLabel={transcribing ? 'جارٍ تحويل التسجيل' : recording ? 'إيقاف التسجيل والتحويل إلى نص' : 'بدء التسجيل'} style={[styles.mic, recording && styles.micActive]}>
            {recording ? <Text style={styles.micGlyph}>■</Text> : <Image source={require('./assets/equal.png')} style={{ width: 27, height: 27 }} />}
          </Pressable>
        </View>
        <View style={styles.divider}>
          <View style={styles.rule} /><Image source={require('./assets/mail.png')} style={{ width: 20, height: 20 }} /><View style={styles.rule} />
        </View>
        <View style={styles.assistantCard}>
          <Text style={styles.body}>تعليق المساعد هنا ....</Text>
        </View>
      </View>

      <View style={styles.actions}>
        <Pressable style={styles.action}><Text style={styles.actionText}>إرسال للإيميل</Text><Image source={require('./assets/summary.png')} style={{ width: 15, height: 15 }} /></Pressable>
        <Pressable style={styles.action}><Text style={styles.actionText}>أهم النقاط السابقة</Text><Image source={require('./assets/send.png')} style={{ width: 15, height: 15 }} /></Pressable>
      </View>
      <View style={styles.composer}>
        <Image source={require('./assets/clip.png')} style={{ width: 23, height: 23 }} />
        <Text style={styles.placeholder}>اكتب رسالتك هنا…</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="إرسال الرسالة" style={styles.send}><Image source={require('./assets/microphone.png')} style={{ width: 23, height: 23 }} /></Pressable>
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
  placeholder: { color: '#d1cdca', fontSize: 13, fontFamily: 'Cairo_400Regular', flex: 1, textAlign: 'right' },
  send: { height: 44, width: 44, borderRadius: 22, backgroundColor: colors.amber, alignItems: 'center', justifyContent: 'center' },
});
