export const paragraphRules = { sentences: 5, pauseMs: 2000, durationMs: 30000 } as const;

export type SpeechTiming = { start: number; end?: number };
type Row = { id: string; text: string; partial: boolean; start: number; end?: number; speaker?: number };

export function paragraphStarts(rows: Row[]) {
  const starts = new Set<string>();
  let paragraphStart = 0;
  let sentences = 0;
  let previous: Row | undefined;
  for (const row of rows) {
    if (!row.text.trim()) continue;
    const text = row.text.trim();
    const terminals = text.match(/[。！？؟]+|[.!?]+(?=$|\s)/gu)?.length ?? 0;
    const count = terminals + (!row.partial && !/[.!?。！？؟]$/u.test(text) ? 1 : 0);
    if (!previous || sentences >= paragraphRules.sentences ||
        (sentences > 0 && sentences + count > paragraphRules.sentences && !row.partial) ||
        row.start - (previous.end ?? previous.start) >= paragraphRules.pauseMs ||
        row.start - paragraphStart >= paragraphRules.durationMs ||
        (row.speaker !== undefined && previous.speaker !== undefined && row.speaker !== previous.speaker)) {
      starts.add(row.id);
      paragraphStart = row.start;
      sentences = 0;
    }
    sentences += count;
    previous = row;
  }
  return starts;
}
