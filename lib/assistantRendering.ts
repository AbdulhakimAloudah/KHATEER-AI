import type { KhateerSegment } from './repository';

export type UtteranceDraft = { id: string; text: string };

export function reviseUtterance(previous: UtteranceDraft | null, text: string, makeId: () => string): UtteranceDraft {
  return previous?.text === text ? previous : { id: previous?.id ?? makeId(), text };
}

export function visibleUtterances(segments: KhateerSegment[], draft: UtteranceDraft | null) {
  const rows = segments.map((part) => ({ id: part.id, text: part.source_text, translation: part.translation, partial: false }));
  if (draft && !rows.some((row) => row.id === draft.id)) {
    rows.push({ ...draft, translation: '', partial: true });
  }
  return rows;
}

export const answerRowKey = (questionId: string) => 'answer-' + questionId;
