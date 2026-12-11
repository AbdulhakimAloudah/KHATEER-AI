import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync, useAudioStream } from 'expo-audio';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { ensureSupabaseSession } from './cloud';
import { createLiveTranslation, type LiveUtterance } from './qwenLiveTranslation';
import { dictationLimitMs } from './questionTranscription';

export type QwenMode = { type: 'asr'; language: 'ar-SA' | 'zh-CN' } |
  { type: 'translate'; target: 'ar-SA' | 'zh-CN'; onUtterance: (turn: LiveUtterance, final: boolean) => void; newId: () => string; speakerOffset: number };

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
  onSpeech?: (speaking: boolean) => void;
};
type Run = {
  socket?: WebSocket;
  timer?: ReturnType<typeof setTimeout>;
  ready: boolean;
  recording: boolean;
  stopping: boolean;
  translating: boolean;
  rotating: boolean;
  retried: boolean;
  lostAudio: boolean;
  paused?: boolean;
  translation?: ReturnType<typeof createLiveTranslation>;
  pending: string[];
  callbacks: SpeechCallbacks;
};

export function useQwenSpeech() {
  const active = useRef<Run | null>(null);
  const dictation = useRef<{ frames: string[]; samples: number; standalone: boolean } | null>(null);
  const { stream } = useAudioStream({
    sampleRate,
    channels: 1,
    encoding: 'int16',
    onBuffer: (buffer) => {
      const run = active.current;
      const question = dictation.current;
      if ((!run || run.stopping || run.paused) && !question) return;
      // Split large native buffers to stay within the relay's frame limit.
      const frameSize = Math.round(buffer.sampleRate / 10) * 2;
      for (let offset = 0; offset < buffer.data.byteLength; offset += frameSize) {
        const data = buffer.data.slice(offset, offset + frameSize);
        const audio = encodeAudio(data, buffer.sampleRate);
        if (question && question.samples < sampleRate * dictationLimitMs / 1000) {
          question.frames.push(audio);
          question.samples += Math.round(data.byteLength / 2 * sampleRate / buffer.sampleRate);
        }
        if (!run || run.stopping || run.paused) continue;
        const audioFrame = frame('input_audio_buffer.append', { audio });
        if (run.ready && !run.rotating && run.socket?.readyState === WebSocket.OPEN) {
          run.socket.send(audioFrame);
        } else {
          run.pending.push(audioFrame);
          if (run.pending.length > 100) {
            run.pending.shift();
            run.lostAudio = true;
          }
        }
      }
    },
  });

  const interruption = 'انقطع اتصال الترجمة. احتُفظ بالنص المستلم وقد تكون بعض العبارات غير مكتملة.';
  function end(run: Run, error?: string, discard = false) {
    if (active.current !== run) return;
    active.current = null;
    clearTimeout(run.timer);
    if (run.recording && !dictation.current) stream.stop();
    if (dictation.current && run.recording) dictation.current.standalone = true;
    run.socket?.close();
    const incomplete = !discard && run.translation?.flush();
    run.callbacks.onEnd(error ?? (run.translating && (incomplete || run.lostAudio) ? interruption : undefined));
  }

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active' && active.current?.recording) end(active.current);
    });
    return () => {
      subscription.remove();
      finishDictation();
      const run = active.current;
      if (run) end(run);
    };
  }, [stream]);

  async function start(mode: QwenMode, callbacks: SpeechCallbacks) {
    if (active.current) return;
    const run: Run = { callbacks, ready: false, recording: false, stopping: false, rotating: false,
      translating: mode.type === 'translate', retried: false, lostAudio: false, pending: [] };
    active.current = run;
    const connectionError = 'تعذّر الاتصال بمحرك Qwen. تحقق من الإنترنت أو اختر محرك الهاتف من الإعدادات.';
    let speakerCount = mode.type === 'translate' ? mode.speakerOffset : 0;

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
        const path = mode.type === 'translate' ? 'qwen-livetranslate' : 'qwen-asr';
        const socket = new Socket(`${host}/functions/v1/${path}`, [], {
          headers: {
            apikey: process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
            Authorization: `Bearer ${session.access_token}`,
          },
        });
        run.socket = socket;
        run.timer = setTimeout(() => end(run, connectionError), 15000);
        if (mode.type === 'translate') {
          const speakers = new Map<number, number>();
          run.translation = createLiveTranslation(mode.onUtterance, (id) => {
            if (!speakers.has(id)) speakers.set(id, ++speakerCount);
            return speakers.get(id)!;
          }, mode.newId);
        }
        socket.onopen = () => {
          if (mode.type === 'translate') return;
          socket.send(frame('session.update', {
          session: {
            input_audio_format: 'pcm',
            sample_rate: sampleRate,
            input_audio_transcription: { language: mode.language === 'ar-SA' ? 'ar' : 'zh' },
            turn_detection: { type: 'server_vad', threshold: 0, silence_duration_ms: 450 },
          },
          }));
        };
        socket.onmessage = async ({ data }) => {
          if (active.current !== run || run.socket !== socket) return;
          try {
            const event = JSON.parse(data);
            if ((event.code ?? event.error?.code) === 'AccessDenied.Unpurchased') {
              end(run, 'حساب Alibaba Cloud يحتاج إلى تفعيل الوصول إلى نموذج Qwen الصوتي. يمكنك استخدام محرك الهاتف مؤقتًا.');
              return;
            }
            switch (event.type) {
              case 'session.created':
                if (mode.type === 'translate') socket.send(frame('khateer.configure', { target: mode.target }));
                break;
              case 'session.updated':
                if (run.ready) break;
                clearTimeout(run.timer);
                run.ready = true;
                for (const frame of run.pending.splice(0)) socket.send(frame);
                if (run.stopping) {
                  socket.send(frame('session.finish'));
                  run.timer = setTimeout(() => end(run, interruption), 10000);
                } else if (!run.recording) {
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
                if (run.translation) run.translation.handle(event);
                else callbacks.onFinal(event.transcript ?? '');
                break;
              case 'input_audio_buffer.speech_started':
              case 'input_audio_buffer.speech_stopped':
                if (run.translation) run.translation.handle(event);
                else callbacks.onSpeech?.(event.type === 'input_audio_buffer.speech_started');
                break;
              case 'khateer.session.rotate':
                run.rotating = true;
                if (run.translating) socket.send(frame('session.finish'));
                break;
              case 'session.finished':
                if (!run.rotating || (run.stopping && !run.pending.length)) end(run);
                break;
              case 'error':
                if (mode.type === 'translate' && ['InvalidApiKey', 'AccessDenied'].includes(event.error?.code)) {
                  end(run, 'رفض Alibaba Cloud مفتاح الخدمة أو صلاحية نموذج LiveTranslate في المنطقة الحالية.');
                  break;
                }
                end(run, connectionError);
                break;
              case 'conversation.item.input_audio_transcription.failed':
                end(run, connectionError);
                break;
              default:
                run.translation?.handle(event);
            }
          } catch {
            end(run, connectionError);
          }
        };
        socket.onerror = () => { if (!run.translating && !run.rotating) end(run, connectionError); };
        socket.onclose = ({ code }) => {
          if (active.current !== run || run.socket !== socket) return;
          clearTimeout(run.timer);
          if (run.translating) {
            if (run.translation?.flush()) run.lostAudio = true;
            if ((run.rotating || code === 1012) && (!run.stopping || run.pending.length)) {
              run.retried = false;
              void connect();
            } else if (run.recording && !run.stopping && !run.retried) {
              run.ready = false;
              run.retried = true;
              run.lostAudio = true;
              run.timer = setTimeout(() => void connect(), 800);
            } else end(run, run.recording ? interruption : connectionError);
            return;
          }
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
    if (!run.translating && (!run.ready || run.socket?.readyState !== WebSocket.OPEN)) { end(run); return; }
    run.stopping = true;
    if (run.recording) {
      if (!dictation.current) stream.stop();
      else dictation.current.standalone = true;
      run.recording = false;
    }
    if (run.translating && (!run.ready || run.rotating)) return;
    clearTimeout(run.timer);
    if (!run.rotating) run.socket?.send(frame('session.finish'));
    run.timer = setTimeout(() => end(run, run.translating ? interruption : undefined), run.translating ? 10000 : 5000);
  }

  async function startDictation() {
    const run = active.current;
    if (run && (!run.recording || run.stopping)) throw new Error('انتظر حتى يستقر اتصال الترجمة ثم أعد المحاولة.');
    const capture = { frames: [] as string[], samples: 0, standalone: !run };
    dictation.current = capture;
    if (run) {
      run.paused = true;
      return;
    }
    const currentPermission = await getRecordingPermissionsAsync();
    if (dictation.current !== capture) return;
    const permission = currentPermission.granted ? currentPermission : await requestRecordingPermissionsAsync();
    if (dictation.current !== capture) return;
    if (!permission.granted) throw new Error('يلزم السماح باستخدام الميكروفون للإملاء.');
    await stream.start();
    if (dictation.current !== capture && !active.current && !dictation.current) stream.stop();
  }

  function finishDictation() {
    const capture = dictation.current;
    dictation.current = null;
    if (active.current?.paused) active.current.paused = false;
    if (capture?.standalone) stream.stop();
    return capture?.frames ?? [];
  }

  return {
    start, stop, startDictation, finishDictation,
    cancel: (discard = false) => { if (active.current) end(active.current, undefined, discard); },
  };
}
