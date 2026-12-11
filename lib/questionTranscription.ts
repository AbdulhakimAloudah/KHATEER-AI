import { ensureSupabaseSession } from './cloud';
import { dictationSampleRate, encodePcmBase64 } from './dictationAudio';
import { createQwenAudioQueue } from './qwenAudioQueue';

const silentFrame = encodePcmBase64(new Uint8Array(dictationSampleRate / 10 * 2));

export function openQuestionTranscription() {
  const pending = createQwenAudioQueue();
  const items = new Map<string, { partial: string; final: string }>();
  const fail = 'تعذّر تفريغ السؤال الصوتي. تحقق من الاتصال وسجّل السؤال مجددًا.';
  let socket: WebSocket | undefined;
  let configured = false;
  let ready = false;
  let finishing = false;
  let finishSent = false;
  let trailingSilence = 0;
  let closed = false;
  let sequence = 0;
  let timer: ReturnType<typeof setTimeout>;
  let pumpTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveResult!: (text: string) => void;
  let rejectResult!: (error: Error) => void;
  const result = new Promise<string>((resolve, reject) => {
    resolveResult = resolve;
    rejectResult = reject;
  });

  function close(error?: string) {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    clearTimeout(pumpTimer);
    pending.clear();
    const text = [...items.values()].map(({ final }) => final.trim()).filter(Boolean).join(' ');
    items.clear();
    socket?.close();
    if (error || !text) rejectResult(new Error(error || 'لم يظهر كلام واضح في التسجيل.'));
    else resolveResult(text);
  }

  function send(type: string, body: object = {}) {
    socket!.send(JSON.stringify({ ...body, type, event_id: `dictation_${++sequence}` }));
  }

  function drain() {
    if (!ready || closed || pumpTimer) return;
    try {
      const audioFrames = Math.min(4, pending.length);
      pending.drain((audio) => send('input_audio_buffer.append', { audio }), audioFrames);
      const silenceFrames = Math.min(4 - audioFrames, trailingSilence);
      for (let index = 0; index < silenceFrames; index++) {
        send('input_audio_buffer.append', { audio: silentFrame });
      }
      trailingSilence -= silenceFrames;
      if (pending.length || trailingSilence || audioFrames + silenceFrames === 4) {
        pumpTimer = setTimeout(() => {
          pumpTimer = undefined;
          drain();
        }, 30);
        return;
      }
      if (finishing && !finishSent) {
        finishSent = true;
        send('session.finish');
        clearTimeout(timer);
        timer = setTimeout(() => close(fail), 10000);
      }
    } catch {
      close(fail);
    }
  }

  async function connect() {
    try {
      const session = await ensureSupabaseSession();
      if (closed) return;
      if (!session) { close(fail); return; }
      const host = process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/^https:/, 'wss:');
      const Socket = WebSocket as unknown as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket;
      socket = new Socket(`${host}/functions/v1/qwen-asr`, [], {
        headers: {
          apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
          Authorization: `Bearer ${session.access_token}`,
        },
      });
      socket.onmessage = ({ data }) => {
        if (closed) return;
        try {
          const event = JSON.parse(data);
          switch (event.type) {
            case 'session.created':
              if (configured) break;
              configured = true;
              send('session.update', {
                session: {
                  input_audio_format: 'pcm', sample_rate: dictationSampleRate,
                  turn_detection: { type: 'server_vad', threshold: 0.16, silence_duration_ms: 900 },
                },
              });
              break;
            case 'session.updated':
              if (ready || !configured) break;
              ready = true;
              clearTimeout(timer);
              timer = setTimeout(() => close(fail), 60000);
              drain();
              break;
            case 'conversation.item.created':
              if (event.item?.role === 'user' && !items.has(event.item.id)) {
                items.set(event.item.id, { partial: '', final: '' });
              }
              break;
            case 'conversation.item.input_audio_transcription.text': {
              const id = event.item_id;
              if (!id || items.get(id)?.final) break;
              items.set(id, { partial: (event.text ?? '') + (event.stash ?? ''), final: '' });
              break;
            }
            case 'conversation.item.input_audio_transcription.completed': {
              const id = event.item_id ?? event.event_id ?? String(items.size);
              items.set(id, { partial: '', final: event.transcript ?? '' });
              break;
            }
            case 'session.finished':
              close(finishSent ? undefined : fail);
              break;
            case 'error':
            case 'conversation.item.input_audio_transcription.failed':
              close(fail);
              break;
          }
        } catch {
          close(fail);
        }
      };
      socket.onerror = () => close(fail);
      socket.onclose = () => close(fail);
    } catch {
      close(fail);
    }
  }

  timer = setTimeout(() => close(fail), 15000);
  void connect();
  return {
    append(audio: string) {
      if (closed || finishing) return;
      if (!pending.append(audio)) { close(fail); return; }
      drain();
    },
    finish() {
      if (finishing || closed) return;
      // A short clip may finish before Qwen has received its first frame.
      // Give the configured VAD its usual utterance boundary in that case.
      if (!ready) trailingSilence = 10;
      finishing = true;
      drain();
    },
    cancel: () => close('أُلغي الإملاء.'),
    result,
  };
}
