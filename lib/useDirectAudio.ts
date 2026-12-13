import { createAudioPlayer, setAudioModeAsync } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { liveTranslationWav } from './liveTranslationWav';

type Clip = { file: File; bytes: number };
const cacheLimit = 24_000_000;

function remove(file: File) {
  try { if (file.exists) file.delete(); } catch { /* The OS can evict cache files. */ }
}

export function useDirectAudio() {
  const clips = useRef(new Map<string, Clip>());
  const bytes = useRef(0);
  const queue = useRef<string[]>([]);
  const pending = useRef<{ id: string; chunks: string[]; size: number }[]>([]);
  const pendingSize = useRef(0);
  const playback = useRef<{ id: string; dispose: () => void } | null>(null);
  const blocked = useRef(false);
  const foreground = useRef(true);
  const [available, setAvailable] = useState<ReadonlySet<string>>(new Set());
  const [playing, setPlaying] = useState<string>();
  const [failed, setFailed] = useState(false);

  const clearPlayer = useCallback(() => {
    playback.current?.dispose();
    playback.current = null;
  }, []);

  const playNext = useCallback(function playNext() {
    if (blocked.current || !foreground.current || playback.current) return;
    const id = queue.current.shift();
    if (!id) return;
    const clip = clips.current.get(id);
    let dispose: (() => void) | undefined;
    try {
      if (!clip?.file.exists) throw new Error('Cached audio unavailable');
      const player = createAudioPlayer(clip.file.uri);
      let subscription: ReturnType<typeof player.addListener> | undefined;
      let timeout: ReturnType<typeof setTimeout> | undefined;
      dispose = () => {
        clearTimeout(timeout);
        subscription?.remove();
        try { player.remove(); } catch { /* The player may already be released. */ }
      };
      playback.current = { id, dispose };
      const finish = (failure: boolean) => {
        if (playback.current?.dispose !== dispose) return;
        clearPlayer();
        setPlaying(undefined);
        if (failure) setFailed(true);
        playNext();
      };
      timeout = setTimeout(() => finish(true), clip.bytes / 48 + 12_000);
      subscription = player.addListener('playbackStatusUpdate', (status) => {
        if (status.didJustFinish) finish(false);
      });
      setPlaying(id);
      // Expo's iOS stream uses the record-only category. Switch only for playback.
      if (Platform.OS === 'ios') {
        void setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true }).then(() => {
          if (playback.current?.dispose === dispose) player.play();
        }).catch(() => finish(true));
      } else player.play();
    } catch {
      clearPlayer();
      setPlaying(undefined);
      setFailed(true);
      playNext();
    }
  }, [clearPlayer]);

  const save = useCallback((id: string, chunks: string[]) => {
    if (clips.current.has(id)) return;
    const file = new File(Paths.cache, `livetranslate-${id}.wav`);
    try {
      const wav = liveTranslationWav(chunks);
      file.create({ overwrite: true });
      file.write(wav);
      clips.current.set(id, { file, bytes: wav.length });
      bytes.current += wav.length;
      while (bytes.current > cacheLimit) {
        const oldest = [...clips.current].find(([key]) => key !== playback.current?.id);
        if (!oldest) break;
        const [key, clip] = oldest;
        clips.current.delete(key);
        bytes.current -= clip.bytes;
        queue.current = queue.current.filter((pending) => pending !== key);
        remove(clip.file);
      }
      setAvailable(new Set(clips.current.keys()));
      if (foreground.current && clips.current.has(id)) queue.current.push(id);
      playNext();
    } catch {
      remove(file);
      setFailed(true);
    }
  }, [playNext]);

  const add = useCallback((id: string, chunks: string[]) => {
    if (!blocked.current) { save(id, chunks); return; }
    if (pending.current.some((clip) => clip.id === id)) return;
    const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
    pending.current.push({ id, chunks, size });
    pendingSize.current += size;
    while (pendingSize.current > cacheLimit) pendingSize.current -= pending.current.shift()!.size;
  }, [save]);

  const pauseForRecording = useCallback(() => {
    blocked.current = true;
    queue.current = [];
    clearPlayer();
    setPlaying(undefined);
    setFailed(false);
  }, [clearPlayer]);

  const recordingEnded = useCallback(() => {
    blocked.current = false;
    for (const { id, chunks } of pending.current) save(id, chunks);
    pending.current = [];
    pendingSize.current = 0;
    playNext();
  }, [playNext, save]);

  const replay = useCallback((id: string) => {
    if (blocked.current || !clips.current.has(id)) return;
    const stop = playback.current?.id === id;
    clearPlayer();
    setPlaying(undefined);
    setFailed(false);
    if (!stop) queue.current = [id, ...queue.current.filter((pending) => pending !== id)];
    playNext();
  }, [clearPlayer, playNext]);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      foreground.current = state === 'active';
      if (state === 'background') {
        queue.current = [];
        clearPlayer();
        setPlaying(undefined);
      }
    });
    return () => {
      subscription.remove();
      clearPlayer();
      queue.current = [];
      pending.current = [];
      pendingSize.current = 0;
      clips.current.forEach(({ file }) => remove(file));
      clips.current.clear();
      bytes.current = 0;
    };
  }, [clearPlayer]);

  return { available, playing, failed, add, replay, pauseForRecording, recordingEnded };
}
