import type { AssistantMemory, AssistantFact } from './assistantTypes';
import type { KhateerSegment } from './repository';

export function transcriptGroups(segments: KhateerSegment[]) {
  const groups: { key: string; number: number | null; segments: KhateerSegment[] }[] = [];
  const numbered = new Map<number, typeof groups[number]>();
  for (const segment of segments) {
    const number = segment.batch_number ?? null;
    const previous = groups[groups.length - 1];
    const existing = number === null ? (previous?.number === null ? previous : undefined) : numbered.get(number);
    if (existing) {
      existing.segments.push(segment);
    } else {
      const group = { key: number === null ? segment.id : `batch-${number}`, number, segments: [segment] };
      groups.push(group);
      if (number !== null) numbered.set(number, group);
    }
  }
  return groups;
}

export const batchShade = (number: number | null | undefined) => number && number % 2 === 0 ? 1 : 0;

export function isNearLatest(offset: number, viewport: number, content: number): boolean {
  return content - (Math.max(0, offset) + viewport) <= 48;
}

export function sourceOffset(id: string, groups: Map<string, number>, segments: Map<string, { group: string; y: number }>) {
  const segment = segments.get(id);
  if (!segment) return undefined;
  const groupY = groups.get(segment.group);
  return groupY === undefined ? undefined : groupY + segment.y;
}

export function sessionHighlights(memory: AssistantMemory | undefined, legacySummary = '') {
  const facts = memory?.facts ?? [];
  const replaced = new Set(facts.flatMap((fact) => fact.replaced_by ? [fact.replaced_by] : []));
  const points = facts.filter((fact) => !fact.replaced_by).slice().reverse().map((fact) => ({
    ...fact, updated: replaced.has(fact.id),
  }));
  return { summary: memory?.summary || legacySummary, points };
}

export const pointKind: Record<AssistantFact['kind'], string> = {
  stated: 'معلومة مذكورة', agreement: 'اتفاق', proposal: 'اقتراح', open_question: 'سؤال مفتوح', uncertain: 'غير مؤكدة',
};
