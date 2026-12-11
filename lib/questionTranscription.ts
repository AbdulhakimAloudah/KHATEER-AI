import { ensureSupabaseSession } from './cloud';

export type DictationLanguage = 'ar' | 'zh' | 'en';
export const dictationLimitMs = 25000;
const sampleRate = 16000;
const silentFrame = 'A'.repeat(4267) + '=';

export async function transcribeQuestion(audio: string[], language: DictationLanguage, signal: AbortSignal) {
  const session = await ensureSupabaseSession();
  if (signal.aborted) throw new Error('أُلغي الإملاء.');
  if (!session) throw new Error('تعذّر إنشاء اتصال آمن للإملاء.');
  const host = process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/^https:/, 'wss:');
  const Socket = WebSocket as unknown as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket;
  return await new Promise<string>((resolve, reject) => {
    const socket = new Socket(`${host}/functions/v1/qwen-asr`, [], {
      headers: {
        apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
        Authorization: `Bearer ${session.access_token}`,
      },
    });
    const finals = new Map<string, string>();
    let sent = false;
    let closed = false;
    let sequence = 0;
    const send = (type: string, body: object = {}) => socket.send(JSON.stringify({ ...body, type, event_id: `dictation_${++sequence}` }));
    const fail = 'تعذّر تفريغ السؤال الصوتي. تحقق من الاتصال ثم أعد المحاولة.';
    const close = (error?: string) => {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      socket.close();
      const result = [...finals.values()].map((text) => text.trim()).filter(Boolean).join(' ');
      if (error || !result) reject(new Error(error || 'لم يظهر كلام واضح في التسجيل.'));
      else resolve(result);
    };
    const abort = () => close(fail);
    const timer = setTimeout(() => close(fail), 30000);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) { abort(); return; }
    socket.onopen = () => send('session.update', {
      session: {
        input_audio_format: 'pcm', sample_rate: sampleRate, input_audio_transcription: { language },
        turn_detection: { type: 'server_vad', threshold: 0, silence_duration_ms: 450 },
      },
    });
    socket.onmessage = async ({ data }) => {
      try {
        const event = JSON.parse(data);
        if (event.type === 'session.updated' && !sent) {
          sent = true;
          for (const [index, frame] of [...audio, ...Array<string>(6).fill(silentFrame)].entries()) {
            if (closed) return;
            send('input_audio_buffer.append', { audio: frame });
            // Allow the socket to drain between bursts while translation resumes independently.
            if (index % 4 === 3) await new Promise<void>((next) => setTimeout(next, 30));
          }
          if (closed) return;
          send('session.finish');
        } else if (event.type === 'conversation.item.input_audio_transcription.completed') {
          finals.set(event.item_id ?? event.event_id ?? String(finals.size), event.transcript ?? '');
        } else if (event.type === 'session.finished') close();
        else if (event.type === 'error' || event.type === 'conversation.item.input_audio_transcription.failed') close(fail);
      } catch { close(fail); }
    };
    socket.onerror = () => close(fail);
    socket.onclose = () => close(fail);
  });
}
