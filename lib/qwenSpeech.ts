import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync, useAudioStream } from 'expo-audio';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';
import { ensureSupabaseSession } from './cloud';
import { createLiveTranslation, type LiveUtterance } from './qwenLiveTranslation';
import { createDictationAudio, encodePcmBase64 } from './dictationAudio';
import { createQwenAudioQueue } from './qwenAudioQueue';

export type QwenMode = { type: 'asr'; language: 'ar-SA' | 'zh-CN' } |
  { type: 'translate'; target: 'ar-SA' | 'zh-CN'; onUtterance: (turn: LiveUtterance, final: boolean) => void; newId: () => string; speakerOffset: number;
    finalSourceOnlyOnFlush?: boolean; onAudio?: (turnId: string, chunks: string[]) => void };

const sampleRate = 16000;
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
  return encodePcmBase64(bytes);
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
  capturing: boolean;
  recording: boolean;
  stopping: boolean;
  translating: boolean;
  rotating: boolean;
  retried: boolean;
  lostAudio: boolean;
  sentAudio: boolean;
  paused?: boolean;
  translation?: ReturnType<typeof createLiveTranslation>;
  pending: ReturnType<typeof createQwenAudioQueue>;
  callbacks: SpeechCallbacks;
};

export function useQwenSpeech() {
  const active = useRef<Run | null>(null);
  const nativeStart = useRef<Promise<void> | null>(null);
  const permissionGranted = useRef(false);
  const dictation = useRef<{ audio: ReturnType<typeof createDictationAudio>; standalone: boolean } | null>(null);
  const { stream } = useAudioStream({
    sampleRate,
    channels: 1,
    encoding: 'int16',
    onBuffer: (buffer) => {
      const run = active.current;
      dictation.current?.audio.append(buffer.data, buffer.sampleRate, buffer.channels);
      if (!run?.capturing || run.stopping || run.paused) return;
      // Split large native buffers to stay within the relay's frame limit.
      const frameSize = Math.round(buffer.sampleRate / 10) * 2;
      for (let offset = 0; offset < buffer.data.byteLength; offset += frameSize) {
        const data = buffer.data.slice(offset, offset + frameSize);
        const audio = encodeAudio(data, buffer.sampleRate);
        if (!run.pending.append(audio)) {
          end(run, 'تأخر اتصال الترجمة وامتلأ مخزن الصوت المؤقت. أعد بدء التسجيل.');
          return;
        }
      }
      try { drain(run); } catch { run.socket?.close(); }
    },
  });

  const interruption = 'انقطع اتصال الترجمة. احتُفظ بالنص المستلم وقد تكون بعض العبارات غير مكتملة.';
  async function startCapture(isCurrent: () => boolean) {
    if (nativeStart.current) await nativeStart.current.catch(() => {});
    if (!isCurrent()) return;
    const start = stream.start();
    nativeStart.current = start;
    try { await start; }
    finally {
      if (!isCurrent()) stream.stop();
      nativeStart.current = null;
    }
  }

  function drain(run: Run) {
    const socket = run.socket;
    if (!run.ready || run.rotating || socket?.readyState !== WebSocket.OPEN) return;
    run.pending.drain((audio) => {
      socket.send(frame('input_audio_buffer.append', { audio }));
      run.sentAudio = true;
    });
  }

  function finish(run: Run) {
    drain(run);
    run.socket?.send(frame('session.finish'));
    clearTimeout(run.timer);
    run.timer = setTimeout(() => end(run, interruption), run.translating ? 10000 : 5000);
  }

  function end(run: Run, error?: string, discard = false) {
    if (active.current !== run) return;
    active.current = null;
    clearTimeout(run.timer);
    run.pending.clear();
    if (run.recording && !dictation.current) stream.stop();
    if (dictation.current && run.recording) dictation.current.standalone = true;
    run.socket?.close();
    const incomplete = !discard && run.translation?.flush();
    run.callbacks.onEnd(error ?? (incomplete || run.lostAudio ? interruption : undefined));
  }

  useEffect(() => {
    let revision = 0;
    function refreshPermission() {
      const current = ++revision;
      void getRecordingPermissionsAsync().then(({ granted }) => {
        if (current === revision) permissionGranted.current = granted;
      }).catch(() => {});
    }
    refreshPermission();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'background') {
        revision++;
        permissionGranted.current = false;
        if (active.current?.capturing) end(active.current);
      } else if (state === 'active') {
        refreshPermission();
      }
    });
    return () => {
      revision++;
      permissionGranted.current = false;
      subscription.remove();
      finishDictation(true);
      const run = active.current;
      if (run) end(run);
    };
  }, [stream]);

  async function start(mode: QwenMode, callbacks: SpeechCallbacks) {
    if (active.current || dictation.current) return;
    const run: Run = { callbacks, ready: false, capturing: false, recording: false, stopping: false, rotating: false,
      translating: mode.type === 'translate', retried: false, lostAudio: false, sentAudio: false, pending: createQwenAudioQueue() };
    active.current = run;
    const connectionError = 'تعذّر الاتصال بمحرك Qwen. تحقق من الإنترنت أو اختر محرك الهاتف من الإعدادات.';
    let speakerCount = mode.type === 'translate' ? mode.speakerOffset : 0;

    async function connect() {
      try {
        run.ready = false;
        run.rotating = false;
        run.sentAudio = false;
        run.timer = setTimeout(() => end(run, connectionError), 15000);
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
        if (mode.type === 'translate') {
          const speakers = new Map<number, number>();
          run.translation = createLiveTranslation(mode.onUtterance, (id) => {
            if (!speakers.has(id)) speakers.set(id, ++speakerCount);
            return speakers.get(id)!;
          }, mode.newId, mode.finalSourceOnlyOnFlush, mode.onAudio);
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
        socket.onmessage = ({ data }) => {
          if (active.current !== run || run.socket !== socket) return;
          try {
            const event = JSON.parse(data);
            if ((event.code ?? event.error?.code) === 'AccessDenied.Unpurchased') {
              end(run, 'حساب Alibaba Cloud يحتاج إلى تفعيل الوصول إلى نموذج Qwen الصوتي. يمكنك استخدام محرك الهاتف مؤقتًا.');
              return;
            }
            switch (event.type) {
              case 'session.created':
                if (mode.type === 'translate') socket.send(frame('khateer.configure', {
                  target: mode.target, ...(mode.onAudio ? { audio_output: true } : {}),
                }));
                break;
              case 'session.updated':
                if (run.ready) break;
                clearTimeout(run.timer);
                run.ready = true;
                if (run.stopping) finish(run);
                else drain(run);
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
        socket.onerror = () => socket.close();
        socket.onclose = ({ code }) => {
          if (active.current !== run || run.socket !== socket) return;
          clearTimeout(run.timer);
          run.ready = false;
          if (run.translation?.flush()) run.lostAudio = true;
          if ((run.rotating || code === 1012) && (!run.stopping || run.pending.length)) {
            run.retried = false;
            void connect();
          } else if ((!run.stopping || run.pending.length) && !run.retried) {
            run.retried = true;
            // The provider doesn't acknowledge individual audio frames. Resend only unsent audio.
            run.lostAudio ||= run.sentAudio;
            run.timer = setTimeout(() => void connect(), 800);
          } else end(run, run.sentAudio || run.lostAudio ? interruption : connectionError);
        };
      } catch {
        end(run, connectionError);
      }
    }

    try {
      if (!permissionGranted.current) {
        const currentPermission = await getRecordingPermissionsAsync();
        if (active.current !== run) return;
        const permission = currentPermission.granted ? currentPermission : await requestRecordingPermissionsAsync();
        if (active.current !== run) return;
        if (!permission.granted) { end(run, 'يلزم السماح باستخدام الميكروفون.'); return; }
        permissionGranted.current = true;
      }
      // Expo Audio checks permission again natively before starting the stream.
      run.capturing = true;
      const microphone = startCapture(() => active.current === run && !run.stopping);
      void connect();
      await microphone;
      if (active.current !== run || run.stopping) return;
      run.recording = true;
      callbacks.onStart();
    } catch {
      permissionGranted.current = false;
      end(run, 'تعذّر تشغيل الميكروفون.');
    }
  }

  function stop() {
    const run = active.current;
    if (!run || run.stopping) return;
    if (!run.capturing && !run.recording && !run.socket) {
      end(run);
      return;
    }
    run.stopping = true;
    run.capturing = false;
    if (run.recording) {
      if (!dictation.current) stream.stop();
      else dictation.current.standalone = true;
      run.recording = false;
    }
    if (!run.ready || run.rotating) return;
    try { finish(run); } catch { end(run, interruption); }
  }

  async function startDictation(onLevel: (level: number) => void, onFrame: (audio: string) => void) {
    const run = active.current;
    if (run && (!run.recording || run.stopping)) throw new Error('انتظر حتى يستقر اتصال الترجمة ثم أعد المحاولة.');
    const capture = { audio: createDictationAudio(onLevel, onFrame), standalone: !run };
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
    await startCapture(() => dictation.current === capture);
  }

  function finishDictation(discard = false) {
    const capture = dictation.current;
    dictation.current = null;
    if (active.current?.paused) active.current.paused = false;
    if (capture?.standalone && !nativeStart.current) stream.stop();
    return !discard && !!capture?.audio.finish();
  }

  return {
    start, stop, startDictation, finishDictation,
    cancel: (discard = false) => { if (active.current) end(active.current, undefined, discard); },
  };
}
