import { StatusBar } from 'expo-status-bar';
import { I18nManager, Pressable, SafeAreaView, StyleSheet, Text, View } from 'react-native';

I18nManager.allowRTL(true);
I18nManager.forceRTL(true);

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
  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="light" />
      <View style={styles.header}>
        <View style={styles.headingRow}>
          <View style={styles.badge}><Text style={styles.back}>‹</Text></View>
          <Text style={styles.title}>ترجمة مع مساعد</Text>
        </View>
        <Text style={styles.subtitle}>تواصل بلغتك، وافهم أكثر</Text>
      </View>

      <View style={styles.content}>
        <View style={styles.translationCard}>
          <Text style={styles.body}>النص المترجم هنا ....</Text>
          <Pressable accessibilityRole="button" accessibilityLabel="بدء التسجيل" style={styles.mic}>
            <Text style={styles.micGlyph}>●</Text>
          </Pressable>
        </View>
        <View style={styles.divider}>
          <View style={styles.rule} /><Text style={styles.equal}>⇄</Text><View style={styles.rule} />
        </View>
        <View style={styles.assistantCard}>
          <Text style={styles.body}>تعليق المساعد هنا ....</Text>
        </View>
      </View>

      <View style={styles.actions}>
        <Pressable style={styles.action}><Text style={styles.actionText}>إرسال للإيميل</Text></Pressable>
        <Pressable style={styles.action}><Text style={styles.actionText}>أهم النقاط السابقة</Text></Pressable>
      </View>
      <View style={styles.composer}>
        <Text style={styles.attach}>⌁</Text>
        <Text style={styles.placeholder}>اكتب رسالتك هنا…</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="إرسال الرسالة" style={styles.send}><Text style={styles.sendGlyph}>➤</Text></Pressable>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: colors.background, paddingHorizontal: 20, paddingTop: 28, paddingBottom: 24 },
  header: { height: 61, gap: 3 },
  headingRow: { height: 39, flexDirection: 'row', alignItems: 'center', gap: 12 },
  badge: { width: 36, height: 36, borderRadius: 12, backgroundColor: colors.badge, alignItems: 'center', justifyContent: 'center' },
  back: { color: colors.amber, fontSize: 28, lineHeight: 30 },
  title: { flex: 1, color: colors.text, fontSize: 25, lineHeight: 39, fontWeight: '700', textAlign: 'right' },
  subtitle: { color: colors.muted, fontSize: 12, lineHeight: 19, textAlign: 'right' },
  content: { flex: 1, marginTop: 22, gap: 12 },
  translationCard: { flex: 1, minHeight: 0, backgroundColor: colors.surface, borderRadius: 28, paddingHorizontal: 22, paddingTop: 20, paddingBottom: 18, justifyContent: 'space-between' },
  assistantCard: { flex: 1, minHeight: 0, backgroundColor: colors.surface, borderRadius: 28, paddingHorizontal: 22, paddingVertical: 20 },
  body: { color: colors.text, fontSize: 16, lineHeight: 26, textAlign: 'right' },
  mic: { alignSelf: 'center', width: 50, height: 50, borderRadius: 25, backgroundColor: colors.amber, alignItems: 'center', justifyContent: 'center' },
  micGlyph: { color: '#3b3020', fontSize: 18 },
  divider: { height: 20, flexDirection: 'row', alignItems: 'center', gap: 12 },
  rule: { flex: 1, height: 1, backgroundColor: colors.separator },
  equal: { color: colors.amber, fontSize: 18 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 22 },
  action: { flex: 1, height: 38, borderRadius: 12, backgroundColor: '#454241', alignItems: 'center', justifyContent: 'center' },
  actionText: { color: '#ece5dc', fontSize: 11, fontWeight: '600' },
  composer: { height: 60, marginTop: 12, borderRadius: 27, backgroundColor: '#545454', paddingLeft: 16, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: 12 },
  attach: { color: colors.muted, fontSize: 22 },
  placeholder: { color: '#d1cdca', fontSize: 13, flex: 1, textAlign: 'right' },
  send: { height: 44, width: 44, borderRadius: 22, backgroundColor: colors.amber, alignItems: 'center', justifyContent: 'center' },
  sendGlyph: { color: '#3b3020', fontSize: 19 },
});
