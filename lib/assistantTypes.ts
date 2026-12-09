export type AssistantSource = { batch_number: number | null; segment_id: string; quote: string };
export type FactKind = 'stated' | 'agreement' | 'proposal' | 'open_question' | 'uncertain';
export type AssistantFact = {
  id: string;
  topic: string;
  text: string;
  kind: FactKind;
  source: AssistantSource;
  replaced_by?: string;
};
export type BatchResult = {
  status: 'failed' | 'finished';
  comment?: string;
  sources?: AssistantSource[];
  usage?: Record<string, number>;
  created_at?: string;
};
export type AssistantMemory = {
  revision: number;
  summary: string;
  facts: AssistantFact[];
  batches: Record<string, BatchResult>;
};

export const BATCH_RULES = { idleMs: 1800, maxMs: 5000, maxSegments: 4 } as const;
