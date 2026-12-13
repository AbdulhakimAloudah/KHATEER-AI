export const liveTranslationModel = 'qwen3.8-livetranslate-flash-realtime';

export type LiveUtterance = {
  id: string;
  text: string;
  translation: string;
  speaker?: number;
  start?: number;
  end?: number;
  streamed?: boolean;
};

type Turn = LiveUtterance & { sourceFinal?: boolean; translationFinal?: boolean };
type Event = {
  type: string;
  event_id?: string;
  item_id?: string;
  previous_item_id?: string;
  item?: { id: string; role: string };
  speaker_id?: number;
  delta?: string;
  transcript?: string;
  text?: string;
  response_id?: string;
  response?: { id: string; status: string };
};

export const withSpeaker = ({ text, speaker }: LiveUtterance) =>
  !text || speaker === undefined ? text : `المتحدث ${speaker}: ${text}`;

export const speakerNumber = (text: string) => Number(/^المتحدث (\d+): /u.exec(text)?.[1] ?? 0);

export function createLiveTranslation(onUpdate: (turn: LiveUtterance, final: boolean) => void,
  identifySpeaker: (providerId: number) => number, newId: () => string, finalSourceOnlyOnFlush = false,
  onAudio?: (turnId: string, chunks: string[]) => void) {
  const turns = new Map<string, Turn>();
  const links = new Map<string, string>();
  const early = new Map<string, Event[]>();
  const seen = new Set<string>();
  const finished = new Map<string, string>();
  const audio = new Map<string, { itemId: string; chunks: string[]; size: number }>();
  const completedAudio = new Map<string, string[]>();
  const maxAudioChars = 8_000_000;

  function handle(event: Event, replay = false) {
    if (!replay && event.event_id) {
      if (seen.has(event.event_id)) return;
      seen.add(event.event_id);
    }
    if (event.type === 'response.audio.delta' && onAudio) {
      if (!event.response_id || !event.item_id || typeof event.delta !== 'string') return;
      let clip = audio.get(event.response_id);
      if (!clip) {
        if (audio.size >= 4) return;
        clip = { itemId: event.item_id, chunks: [], size: 0 };
        audio.set(event.response_id, clip);
      }
      if (clip.itemId !== event.item_id) return;
      clip.size += event.delta.length;
      if (clip.size <= maxAudioChars) clip.chunks.push(event.delta);
      else clip.chunks.length = 0;
      return;
    }
    if (event.type === 'response.done' && event.response && onAudio) {
      const clip = audio.get(event.response.id);
      audio.delete(event.response.id);
      if (!clip?.chunks.length || event.response.status !== 'completed') return;
      const sourceId = links.get(clip.itemId);
      if (!sourceId) return;
      const turnId = finished.get(sourceId);
      if (turnId) onAudio(turnId, clip.chunks);
      else if (completedAudio.size < 4) completedAudio.set(sourceId, clip.chunks);
      return;
    }
    if (event.type === 'conversation.item.created') {
      if (event.item?.role !== 'assistant' || !event.previous_item_id) return;
      links.set(event.item.id, event.previous_item_id);
      const waiting = early.get(event.item.id);
      early.delete(event.item.id);
      waiting?.forEach((part) => handle(part, true));
      return;
    }
    const isTranslation = event.type === 'response.text.delta' || event.type === 'response.text.done' ||
      event.type === 'response.audio_transcript.delta' || event.type === 'response.audio_transcript.done';
    const isSource = event.type === 'conversation.item.input_audio_transcription.delta' ||
      event.type === 'conversation.item.input_audio_transcription.completed';
    if (!event.item_id || (!isTranslation && !isSource && event.type !== 'input_audio_buffer.speech_started'
      && event.type !== 'input_audio_buffer.speech_stopped')) return;
    const sourceId = isTranslation ? links.get(event.item_id) : event.item_id;
    if (!sourceId) {
      const waiting = early.get(event.item_id) ?? [];
      waiting.push(event);
      early.set(event.item_id, waiting);
      return;
    }
    if (finished.has(sourceId)) return;
    const turn = turns.get(sourceId) ?? { id: newId(), text: '', translation: '' };
    turns.set(sourceId, turn);
    switch (event.type) {
      case 'input_audio_buffer.speech_started':
        turn.start = Date.now();
        if (Number.isInteger(event.speaker_id)) turn.speaker = identifySpeaker(event.speaker_id!);
        break;
      case 'input_audio_buffer.speech_stopped':
        turn.end = Date.now();
        break;
      case 'conversation.item.input_audio_transcription.delta':
        if (!turn.sourceFinal) turn.text += event.delta ?? '';
        break;
      case 'conversation.item.input_audio_transcription.completed':
        turn.text = event.transcript ?? turn.text;
        turn.sourceFinal = true;
        break;
      case 'response.text.delta':
      case 'response.audio_transcript.delta':
        if (!turn.translationFinal && event.delta) {
          turn.streamed = true;
          turn.translation += event.delta;
        }
        break;
      case 'response.text.done':
      case 'response.audio_transcript.done':
        turn.translation = event.transcript ?? event.text ?? turn.translation;
        turn.translationFinal = true;
        break;
    }
    const final = Boolean(turn.sourceFinal && turn.translationFinal);
    if (final) {
      finished.set(sourceId, turn.id);
      turns.delete(sourceId);
    }
    if (final || turn.text || turn.translation) onUpdate({ ...turn }, final);
    if (final) {
      const clip = completedAudio.get(sourceId);
      completedAudio.delete(sourceId);
      if (clip) onAudio?.(turn.id, clip);
    }
  }

  return {
    handle,
    flush() {
      let incomplete = false;
      for (const turn of turns.values()) {
        if (turn.text.trim() && (!finalSourceOnlyOnFlush || turn.sourceFinal)) {
          onUpdate({ ...turn, translation: finalSourceOnlyOnFlush && !turn.translationFinal ? '' : turn.translation }, true);
        }
        if (turn.text.trim() || turn.translation.trim()) incomplete = true;
      }
      turns.clear();
      audio.clear();
      completedAudio.clear();
      return incomplete;
    },
  };
}
