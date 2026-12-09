import { requestRecordingPermissionsAsync, useAudioStream } from 'expo-audio';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { ensureSupabaseSession } from './cloud';

const sampleRate = 16000;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
let eventSequence = 0;

function frame(type: string, payload: object = {}) {
  return JSON.stringify({ ...payload, type, event_id: `khateer_${Date.now()}_${++eventSequence}` });
}

function encodeAudio(data: ArrayBuffer, rate: number) {
  let bytes = new Uint8Array(data);
  if (rate !== sampleRate) {
    const source = new DataView(data);
    const ratio = rate / sampleRate;
    const output = new DataView(new ArrayBuffer(2 * Math.floor(source.byteLength / 2 / ratio)));
    for (let i = 0; i < output.byteLength / 2; i++) {
      const first = Math.floor(i * ratio);
      const last = Math.max(first + 1, Math.floor((i + 1) * ratio));
      let sum = 0;
      for (let j = first; j < last; j++) sum += source.getInt16(j * 2, true);
      output.setInt16(i * 2, Math.round(sum / (last - first)), true);
    }
    bytes = new Uint8Array(output.buffer);
  }
  let encoded = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
    encoded += alphabet[a >>> 2] + alphabet[((a & 3) << 4) | (b >>> 4)]
      + (i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >>> 6)] : '=')
      + (i + 2 < bytes.length ? alphabet[c & 63] : '=');
  }
  return encoded;
}

type SpeechCallbacks = {
  onStart: () => void;
  onPartial: (text: string) => void;
  onFinal: (text: string) => void;
  onEnd: (error?: string) => void;
};
type Run = {
  socket?: WebSocket;
  timer?: ReturnType<typeof setTimeout>;
  ready: boolean;
  recording: boolean;
  stopping: boolean;
  rotating: boolean;
  pending: string[];
  callbacks: SpeechCallbacks;
};

export function useQwenSpeech() {
  const active = useRef<Run | null>(null);
  const { stream } = useAudioStream({
    sampleRate,
    channels: 1,
    encoding: 'int16',
    onBuffer: (buffer) => {
      const run = active.current;
      if (!run || run.stopping) return;
      // Split large native buffers to stay within the relay's frame limit.
      const frameSize = Math.round(buffer.sampleRate / 10) * 2;
      for (let offset = 0; offset < buffer.data.byteLength; offset += frameSize) {
        const audio = encodeAudio(buffer.data.slice(offset, offset + frameSize), buffer.sampleRate);
        const audioFrame = frame('input_audio_buffer.append', { audio });
        if (run.ready && !run.rotating && run.socket?.readyState === WebSocket.OPEN) {
          run.socket.send(audioFrame);
        } else {
          run.pending.push(audioFrame);
          if (run.pending.length > 100) run.pending.shift();
        }
      }
    },
  });

  function end(run: Run, error?: string) {
    if (active.current !== run) return;
    active.current = null;
    clearTimeout(run.timer);
    if (run.recording) stream.stop();
    run.socket?.close();
    run.callbacks.onEnd(error);
  }

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && active.current?.recording) end(active.current);
    });
    return () => {
      subscription.remove();
      const run = active.current;
      if (run) end(run);
    };
  }, [stream]);

  async function start(language: 'ar-SA' | 'zh-CN', callbacks: SpeechCallbacks) {
    if (active.current) return;
    const run: Run = { callbacks, ready: false, recording: false, stopping: false, rotating: false, pending: [] };
    active.current = run;
    const connectionError = 'تعذّر الاتصال بمحرك Qwen. تحقق من الإنترنت أو اختر محرك الهاتف من الإعدادات.';

    async function connect() {
      try {
        run.ready = false;
        run.rotating = false;
        const session = await ensureSupabaseSession();
        if (active.current !== run) return;
        if (!session) throw new Error('Missing Supabase session');
        const host = process.env.EXPO_PUBLIC_SUPABASE_URL?.replace(/^https:/, 'wss:');
        // React Native supports request headers in its WebSocket constructor.
        const Socket = WebSocket as unknown as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket;
        const socket = new Socket(`${host}/functions/v1/qwen-asr`, [], {
          headers: {
            apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
            Authorization: `Bearer ${session.access_token}`,
          },
        });
        run.socket = socket;
        run.timer = setTimeout(() => end(run, connectionError), 15000);
        socket.onopen = () => socket.send(frame('session.update', {
          session: {
            input_audio_format: 'pcm',
            sample_rate: sampleRate,
            input_audio_transcription: { language: language === 'ar-SA' ? 'ar' : 'zh' },
            turn_detection: { type: 'server_vad', threshold: 0, silence_duration_ms: 450 },
          },
        }));
        socket.onmessage = async ({ data }) => {
          if (active.current !== run || run.socket !== socket) return;
          try {
            const event = JSON.parse(data);
            if ((event.code ?? event.error?.code) === 'AccessDenied.Unpurchased') {
              end(run, 'حساب Alibaba Cloud يحتاج إلى تفعيل الوصول إلى نموذج Qwen الصوتي. يمكنك استخدام محرك الهاتف مؤقتًا.');
              return;
            }
            switch (event.type) {
              case 'session.updated':
                clearTimeout(run.timer);
                run.ready = true;
                for (const frame of run.pending.splice(0)) socket.send(frame);
                if (!run.recording) {
                  await stream.start();
                  if (active.current !== run) { if (!active.current) stream.stop(); return; }
                  run.recording = true;
                  callbacks.onStart();
                }
                break;
              case 'conversation.item.input_audio_transcription.text':
                callbacks.onPartial((event.text ?? '') + (event.stash ?? ''));
                break;
              case 'conversation.item.input_audio_transcription.completed':
                callbacks.onFinal(event.transcript ?? '');
                break;
              case 'khateer.session.rotate':
                run.rotating = true;
                break;
              case 'session.finished':
                if (!run.rotating || run.stopping) end(run);
                break;
              case 'error':
              case 'conversation.item.input_audio_transcription.failed':
                end(run, connectionError);
                break;
            }
          } catch {
            end(run, connectionError);
          }
        };
        socket.onerror = () => { if (!run.rotating) end(run, connectionError); };
        socket.onclose = ({ code }) => {
          if (active.current !== run || run.socket !== socket) return;
          if (!run.stopping && (run.rotating || code === 1012)) void connect();
          else end(run, run.stopping ? undefined : connectionError);
        };
      } catch {
        end(run, connectionError);
      }
    }

    try {
      const permission = await requestRecordingPermissionsAsync();
      if (active.current !== run) return;
      if (!permission.granted) { end(run, 'يلزم السماح باستخدام الميكروفون.'); return; }
      await connect();
    } catch {
      end(run, 'تعذّر تشغيل الميكروفون.');
    }
  }

  function stop() {
    const run = active.current;
    if (!run || run.stopping) return;
    if (!run.ready || run.socket?.readyState !== WebSocket.OPEN) { end(run); return; }
    run.stopping = true;
    if (run.recording) {
      stream.stop();
      run.recording = false;
    }
    clearTimeout(run.timer);
    if (!run.rotating) run.socket.send(frame('session.finish'));
    run.timer = setTimeout(() => end(run), 5000);
  }

  return { start, stop, cancel: () => { if (active.current) end(active.current); } };
}
