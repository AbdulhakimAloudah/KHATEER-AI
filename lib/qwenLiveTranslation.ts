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
};

export const withSpeaker = ({ text, speaker }: LiveUtterance) =>
  !text || speaker === undefined ? text : `المتحدث ${speaker}: ${text}`;

export const speakerNumber = (text: string) => Number(/^المتحدث (\d+): /u.exec(text)?.[1] ?? 0);

export function createLiveTranslation(onUpdate: (turn: LiveUtterance, final: boolean) => void,
  identifySpeaker: (providerId: number) => number, newId: () => string, finalSourceOnlyOnFlush = false) {
  const turns = new Map<string, Turn>();
  const links = new Map<string, string>();
  const early = new Map<string, Event[]>();
  const seen = new Set<string>();
  const finished = new Set<string>();

  function handle(event: Event, replay = false) {
    if (!replay && event.event_id) {
      if (seen.has(event.event_id)) return;
      seen.add(event.event_id);
    }
    if (event.type === 'conversation.item.created') {
      if (event.item?.role !== 'assistant' || !event.previous_item_id) return;
      links.set(event.item.id, event.previous_item_id);
      const waiting = early.get(event.item.id);
      early.delete(event.item.id);
      waiting?.forEach((part) => handle(part, true));
      return;
    }
    const isTranslation = event.type === 'response.text.delta' || event.type === 'response.text.done';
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
        if (!turn.translationFinal && event.delta) {
          turn.streamed = true;
          turn.translation += event.delta;
        }
        break;
      case 'response.text.done':
        turn.translation = event.text ?? turn.translation;
        turn.translationFinal = true;
        break;
    }
    const final = Boolean(turn.sourceFinal && turn.translationFinal);
    if (final) {
      finished.add(sourceId);
      turns.delete(sourceId);
    }
    if (final || turn.text || turn.translation) onUpdate({ ...turn }, final);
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
      return incomplete;
    },
  };
}
