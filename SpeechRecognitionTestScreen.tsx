import { StatusBar } from 'expo-status-bar';
import {
  ExpoSpeechRecognitionModule,
  useSpeechRecognitionEvent,
} from 'expo-speech-recognition';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

type Locale = 'ar-SA' | 'zh-CN';

export function SpeechRecognitionTestScreen() {
  const [locale, setLocale] = useState<Locale>('ar-SA');
  const [onDeviceOnly, setOnDeviceOnly] = useState(false);
  const [recognizing, setRecognizing] = useState(false);
  const [starting, setStarting] = useState(false);
  const [partial, setPartial] = useState('');
  const [finalText, setFinalText] = useState('');
  const [errorText, setErrorText] = useState('');
  const [availability, setAvailability] = useState('جارٍ الفحص…');
  const [recognitionService, setRecognitionService] = useState('جارٍ الفحص…');
  const [availableServices, setAvailableServices] = useState<string[]>([]);
  const [supportedLocales, setSupportedLocales] = useState<string[]>([]);
  const [installedLocales, setInstalledLocales] = useState<string[]>([]);
  const [firstPartialMs, setFirstPartialMs] = useState<number | null>(null);
  const [durationMs, setDurationMs] = useState(0);
  const [eventLog, setEventLog] = useState<string[]>([]);
  const sessionStartedAt = useRef<number | null>(null);
  const speechStartedAt = useRef<number | null>(null);
  const firstPartialSeen = useRef(false);
  const finalTextRef = useRef('');

  const addLog = useCallback((message: string) => {
    const stamp = new Date().toLocaleTimeString();
    setEventLog((items) => [`${stamp}  ${message}`, ...items].slice(0, 40));
  }, []);

  const refreshDeviceInfo = useCallback(async () => {
    setAvailability('جارٍ الفحص…');
    try {
      const available = ExpoSpeechRecognitionModule.isRecognitionAvailable();
      setAvailability(available ? 'متاح' : 'غير متاح');
      if (Platform.OS === 'android') {
        const service = ExpoSpeechRecognitionModule.getDefaultRecognitionService().packageName;
        setRecognitionService(service || 'لم يحدد Android خدمة افتراضية');
        setAvailableServices(ExpoSpeechRecognitionModule.getSpeechRecognitionServices());
      } else {
        setRecognitionService('Apple Speech / SFSpeechRecognizer');
        setAvailableServices([]);
      }

      const locales = await ExpoSpeechRecognitionModule.getSupportedLocales({});
      setSupportedLocales(locales.locales ?? []);
      setInstalledLocales(locales.installedLocales ?? []);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      setAvailability(`تعذّر الفحص: ${message}`);
      setSupportedLocales([]);
      setInstalledLocales([]);
    }
  }, []);

  useEffect(() => {
    void refreshDeviceInfo();
  }, [refreshDeviceInfo]);

  useEffect(() => {
    if (!recognizing || sessionStartedAt.current === null) return undefined;
    const timer = setInterval(() => {
      setDurationMs(Date.now() - (sessionStartedAt.current ?? Date.now()));
    }, 200);
    return () => clearInterval(timer);
  }, [recognizing]);

  useSpeechRecognitionEvent('start', () => {
    setRecognizing(true);
    setStarting(false);
    addLog(`بدأ الاستماع (${locale})`);
  });

  useSpeechRecognitionEvent('speechstart', () => {
    speechStartedAt.current = Date.now();
    addLog('اكتشف المحرك بداية الكلام');
  });

  useSpeechRecognitionEvent('result', (event) => {
    const text = event.results[0]?.transcript?.trim() ?? '';
    if (!text) return;
    if (!event.isFinal) {
      setPartial(text);
      if (!firstPartialSeen.current) {
        firstPartialSeen.current = true;
        const startedAt = speechStartedAt.current ?? sessionStartedAt.current;
        const elapsed = startedAt === null ? null : Date.now() - startedAt;
        setFirstPartialMs(elapsed);
        addLog(`أول نتيجة جزئية${elapsed === null ? '' : ` بعد ${elapsed} ms`}: ${text}`);
      }
      return;
    }

    finalTextRef.current = finalTextRef.current
      ? `${finalTextRef.current}\n${text}`
      : text;
    setFinalText(finalTextRef.current);
    setPartial('');
    addLog(`نتيجة نهائية: ${text}`);
  });

  useSpeechRecognitionEvent('end', () => {
    const now = Date.now();
    setRecognizing(false);
    setStarting(false);
    if (sessionStartedAt.current !== null) {
      setDurationMs(now - sessionStartedAt.current);
    }
    addLog('انتهت جلسة التعرف');
  });

  useSpeechRecognitionEvent('error', (event) => {
    setRecognizing(false);
    setStarting(false);
    setErrorText(`${event.error}: ${event.message}`);
    addLog(`خطأ ${event.error}: ${event.message}`);
  });

  const startRecognition = async () => {
    if (recognizing || starting) return;
    setStarting(true);
    setErrorText('');
    setPartial('');
    setFinalText('');
    finalTextRef.current = '';
    setFirstPartialMs(null);
    setDurationMs(0);
    setEventLog([]);
    sessionStartedAt.current = Date.now();
    speechStartedAt.current = null;
    firstPartialSeen.current = false;

    try {
      const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
      if (!permission.granted) {
        setStarting(false);
        setErrorText('لم يتم منح إذن الميكروفون أو التعرف على الكلام.');
        return;
      }
      ExpoSpeechRecognitionModule.start({
        lang: locale,
        interimResults: true,
        continuous: true,
        requiresOnDeviceRecognition: onDeviceOnly,
        maxAlternatives: 1,
      });
    } catch (error) {
      setStarting(false);
      const message = error instanceof Error ? error.message : String(error);
      setErrorText(message);
      addLog(`تعذّر بدء التعرف: ${message}`);
    }
  };

  const stopRecognition = () => {
    if (!recognizing && !starting) return;
    setStarting(false);
    ExpoSpeechRecognitionModule.stop();
  };

  const supported = (candidate: string) => supportedLocales.some(
    (item) => item.toLowerCase().replaceAll('_', '-') === candidate.toLowerCase(),
  );
  const installed = (candidate: string) => installedLocales.some(
    (item) => item.toLowerCase().replaceAll('_', '-') === candidate.toLowerCase(),
  );

  return (
    <View style={styles.screen}>
      <StatusBar style="light" />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>اختبار التعرف الفوري</Text>
        <Text style={styles.subtitle}>اختبار مستقل — لا يرسل الصوت إلى DeepSeek</Text>

        <Text style={styles.sectionTitle}>لغة الكلام</Text>
        <View style={styles.row}>
          <Choice label="العربية · ar-SA" selected={locale === 'ar-SA'} disabled={recognizing || starting} onPress={() => setLocale('ar-SA')} />
          <Choice label="中文 · zh-CN" selected={locale === 'zh-CN'} disabled={recognizing || starting} onPress={() => setLocale('zh-CN')} />
        </View>

        <View style={styles.modeCard}>
          <View style={styles.modeCopy}>
            <Text style={styles.cardTitle}>السماح بخدمة التعرف عبر الإنترنت</Text>
            <Text style={styles.body}>الوضع الافتراضي يسمح لمحرك النظام باستخدام الإنترنت عند الحاجة. قد يختار المحرك المعالجة المحلية حسب الجهاز. لا يتم استدعاء DeepSeek في هذا الاختبار.</Text>
            <Text style={styles.small}>المسار الحالي: {onDeviceOnly ? 'فرض المعالجة على الجهاز — يحتاج نموذجاً محمّلاً' : 'خدمة النظام — الإنترنت مسموح'}</Text>
          </View>
          <Switch value={!onDeviceOnly} onValueChange={(onlineAllowed) => setOnDeviceOnly(!onlineAllowed)} disabled={recognizing || starting} />
        </View>

        <View style={styles.row}>
          <View style={styles.statusCard}>
            <Text style={styles.cardTitle}>حالة المحرك</Text>
            <Text style={styles.body}>{availability}</Text>
            <Text style={styles.small}>التعرف على الجهاز: {ExpoSpeechRecognitionModule.supportsOnDeviceRecognition() ? 'مدعوم' : 'غير مدعوم/غير معروف'}</Text>
          </View>
          <View style={styles.statusCard}>
            <Text style={styles.cardTitle}>الخدمة الافتراضية</Text>
            <Text selectable style={styles.small}>{recognitionService}</Text>
          </View>
        </View>

        <View style={styles.localeCard}>
          <View style={styles.rowBetween}>
            <Text style={styles.cardTitle}>اللغات التي أبلغ عنها الجهاز</Text>
            <Pressable onPress={() => void refreshDeviceInfo()} accessibilityRole="button">
              <Text style={styles.link}>تحديث</Text>
            </Pressable>
          </View>
          <Text style={styles.body}>العربية ar-SA: {supported('ar-SA') ? 'مدعومة' : 'غير ظاهرة بالقائمة'}</Text>
          <Text style={styles.small}>نموذج مثبت: {installed('ar-SA') ? 'نعم' : 'لا/غير مدرج'}</Text>
          <Text style={styles.body}>الصينية zh-CN: {supported('zh-CN') ? 'مدعومة' : 'غير ظاهرة بالقائمة'}</Text>
          <Text style={styles.small}>نموذج مثبت: {installed('zh-CN') ? 'نعم' : 'لا/غير مدرج'}</Text>
          <Text selectable style={styles.small}>القائمة: {supportedLocales.length ? supportedLocales.join(', ') : 'فارغة أو غير متاحة لهذا الجهاز/النظام'}</Text>
          {Platform.OS === 'android' && <Text selectable style={styles.small}>الخدمات: {availableServices.length ? availableServices.join(', ') : 'لم يعرض Android خدمة'}</Text>}
        </View>

        <View style={styles.row}>
          <Pressable onPress={() => void startRecognition()} disabled={recognizing || starting} style={[styles.button, styles.startButton, (recognizing || starting) && styles.dimmed]}>
            {starting ? <ActivityIndicator color="#222" /> : <Text style={styles.buttonText}>ابدأ الاستماع</Text>}
          </Pressable>
          <Pressable onPress={stopRecognition} disabled={!recognizing && !starting} style={[styles.button, styles.stopButton, !recognizing && !starting && styles.dimmed]}>
            <Text style={styles.buttonText}>إيقاف</Text>
          </Pressable>
        </View>

        <View style={styles.measureCard}>
          <Text style={styles.cardTitle}>حالة الجلسة: {recognizing ? 'يستمع الآن' : starting ? 'يبدأ…' : 'متوقف'}</Text>
          <Text style={styles.body}>المدة: {(durationMs / 1000).toFixed(1)} ثانية — تحدث نحو 15 ثانية ثم أوقف.</Text>
          <Text style={styles.body}>زمن أول نتيجة جزئية: {firstPartialMs === null ? 'لم تصل بعد' : `${firstPartialMs} ms`}</Text>
        </View>

        <Text style={styles.sectionTitle}>النص الجزئي — يتغير أثناء الكلام</Text>
        <View style={styles.transcriptCard}>
          <Text selectable style={styles.transcriptText}>{partial || 'بانتظار أول نتيجة جزئية…'}</Text>
        </View>

        <Text style={styles.sectionTitle}>النص النهائي</Text>
        <View style={styles.transcriptCard}>
          <Text selectable style={styles.transcriptText}>{finalText || 'سيظهر النص النهائي عند انتهاء الجملة أو إيقاف الاستماع.'}</Text>
        </View>

        {!!errorText && (
          <View style={styles.errorCard}>
            <Text style={styles.cardTitle}>الخطأ</Text>
            <Text selectable style={styles.errorText}>{errorText}</Text>
          </View>
        )}

        <Text style={styles.sectionTitle}>سجل الاختبار</Text>
        <View style={styles.logCard}>
          {eventLog.length === 0
            ? <Text style={styles.small}>ستظهر هنا أحداث بدء الصوت والنتائج الجزئية والنهائية والأخطاء.</Text>
            : eventLog.map((line, index) => <Text selectable key={`${index}-${line}`} style={styles.logText}>{line}</Text>)}
        </View>
      </ScrollView>
    </View>
  );
}

function Choice(props: { label: string; selected: boolean; disabled: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={props.onPress} disabled={props.disabled} style={[styles.choice, props.selected && styles.choiceSelected, props.disabled && styles.dimmed]}>
      <Text style={styles.choiceText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: '#323232' },
  content: { paddingHorizontal: 18, paddingTop: 26, paddingBottom: 36, gap: 10 },
  title: { color: '#f8f6f2', fontSize: 26, fontWeight: '700', textAlign: 'right' },
  subtitle: { color: '#c8c2bc', fontSize: 14, textAlign: 'right', marginBottom: 14 },
  sectionTitle: { color: '#ffbe58', fontSize: 16, fontWeight: '700', textAlign: 'right', marginTop: 8 },
  row: { flexDirection: 'row', gap: 10 },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  choice: { flex: 1, padding: 13, borderRadius: 14, backgroundColor: '#595151', alignItems: 'center' },
  choiceSelected: { borderWidth: 2, borderColor: '#ffbe58' },
  choiceText: { color: '#f8f6f2', fontSize: 15, fontWeight: '600' },
  modeCard: { backgroundColor: '#454141', borderRadius: 16, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 8 },
  modeCopy: { flex: 1, gap: 5 },
  statusCard: { flex: 1, backgroundColor: '#454141', borderRadius: 14, padding: 12, gap: 5, minHeight: 95 },
  localeCard: { backgroundColor: '#454141', borderRadius: 14, padding: 13, gap: 6 },
  cardTitle: { color: '#f8f6f2', fontSize: 15, fontWeight: '700', textAlign: 'right' },
  body: { color: '#e5e1dd', fontSize: 14, textAlign: 'right', lineHeight: 21 },
  small: { color: '#c8c2bc', fontSize: 12, textAlign: 'right', lineHeight: 18 },
  link: { color: '#ffbe58', fontSize: 13, fontWeight: '700' },
  button: { flex: 1, paddingVertical: 15, borderRadius: 15, alignItems: 'center', justifyContent: 'center', minHeight: 50 },
  startButton: { backgroundColor: '#ffbe58' },
  stopButton: { backgroundColor: '#ed786d' },
  buttonText: { color: '#252323', fontSize: 16, fontWeight: '700' },
  dimmed: { opacity: 0.55 },
  measureCard: { backgroundColor: '#454141', padding: 13, borderRadius: 14, gap: 5 },
  transcriptCard: { minHeight: 90, backgroundColor: '#595151', padding: 14, borderRadius: 14 },
  transcriptText: { color: '#fff', fontSize: 18, textAlign: 'right', lineHeight: 29 },
  errorCard: { backgroundColor: '#612f2c', borderRadius: 14, padding: 13, gap: 6 },
  errorText: { color: '#ffe1dc', fontSize: 14, textAlign: 'left', lineHeight: 21 },
  logCard: { backgroundColor: '#242424', borderRadius: 14, padding: 12, gap: 7 },
  logText: { color: '#d4d0cc', fontSize: 12, lineHeight: 18, textAlign: 'left' },
});
