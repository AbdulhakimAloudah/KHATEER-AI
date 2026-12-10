import type { AssistantMemory, AssistantFact } from './assistantTypes';

export function isNearLatest(offset: number, viewport: number, content: number): boolean {
  return content - (Math.max(0, offset) + viewport) <= 48;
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
