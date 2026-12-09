import { analyzeSavedBatch } from './cloud';
import { addSegment, sealBatch, updateSegment, type KhateerAssistant, type KhateerSegment, type KhateerSession } from './repository';
import { BATCH_RULES, type AssistantMemory } from './assistantTypes';

type Job = { ids: string[]; number?: number };
type Pending = { segments: Record<string, KhateerSegment>; draft: string[]; jobs: Job[] };
type Callbacks = {
  onNumber: (sessionId: string, ids: string[], number: number) => void;
  onMemory: (sessionId: string, memory: AssistantMemory) => void;
  onError: (sessionId: string, message: string) => void;
};

const storageKey = (id: string) => `khateer.assistant.pending.${id}`;
const empty = (): Pending => ({ segments: {}, draft: [], jobs: [] });
const read = (id: string): Pending => JSON.parse(localStorage.getItem(storageKey(id)) ?? 'null') ?? empty();
function change(id: string, edit: (value: Pending) => void) {
  const state = read(id);
  edit(state);
  if (state.draft.length || state.jobs.length || Object.keys(state.segments).length) {
    localStorage.setItem(storageKey(id), JSON.stringify(state));
  } else {
    localStorage.removeItem(storageKey(id));
  }
}

type Timers = { idle: ReturnType<typeof setTimeout>; deadline: ReturnType<typeof setTimeout> };

export function createAssistantBatches(callbacks: Callbacks) {
  const timers = new Map<string, Timers>();
  const running = new Set<string>();
  const failed = new Set<string>();
  const writes = new Map<string, Promise<void>>();
  const savedOriginals = new Set<string>();

  function persist(sessionId: string, segmentId: string) {
    const previous = writes.get(segmentId) ?? Promise.resolve();
    const write = previous.catch(() => undefined).then(async () => {
      const segment = read(sessionId).segments[segmentId];
      if (!segment) return;
      if (!savedOriginals.has(segmentId)) {
        await addSegment(sessionId, segment);
        savedOriginals.add(segmentId);
      }
      if (segment.translation) await updateSegment(sessionId, segment.id, {
        translation: segment.translation, explanation: segment.explanation,
      });
      change(sessionId, (state) => {
        if (state.segments[segmentId]?.translation === segment.translation) delete state.segments[segmentId];
      });
    });
    writes.set(segmentId, write);
    void write.finally(() => {
      if (writes.get(segmentId) === write) writes.delete(segmentId);
    }).catch(() => undefined);
    return write;
  }

  async function drain(sessionId: string, assistant: KhateerAssistant) {
    if (running.has(sessionId) || failed.has(sessionId)) return;
    running.add(sessionId);
    try {
      while (true) {
        const job = read(sessionId).jobs[0];
        if (!job) break;
        await Promise.all(job.ids.map((id) => persist(sessionId, id)));
        const number = job.number ?? await sealBatch(sessionId, job.ids);
        change(sessionId, ({ jobs }) => { jobs[0].number = number; });
        callbacks.onNumber(sessionId, job.ids, number);
        const { memory } = await analyzeSavedBatch(sessionId, number, assistant);
        change(sessionId, ({ jobs }) => { jobs.shift(); });
        callbacks.onMemory(sessionId, memory);
      }
    } catch (error) {
      failed.add(sessionId);
      callbacks.onError(sessionId, error instanceof Error ? error.message : 'تعذّر تحليل الدفعة.');
    } finally {
      running.delete(sessionId);
    }
  }

  function flush(id: string, assistant: KhateerAssistant) {
    const timer = timers.get(id);
    if (timer) {
      clearTimeout(timer.idle);
      clearTimeout(timer.deadline);
      timers.delete(id);
    }
    change(id, (state) => {
      while (state.draft.length) state.jobs.push({ ids: state.draft.splice(0, BATCH_RULES.maxSegments) });
    });
    void drain(id, assistant);
  }

  function capture(id: string, segment: KhateerSegment, assistant: KhateerAssistant) {
    change(id, (state) => {
      state.segments[segment.id] = segment;
      state.draft.push(segment.id);
    });
    void persist(id, segment.id).catch(() => undefined); // Retried before sealing or on reopening.
    if (read(id).draft.length >= BATCH_RULES.maxSegments) {
      flush(id, assistant);
      return;
    }
    const timer = timers.get(id);
    if (timer) clearTimeout(timer.idle);
    timers.set(id, {
      idle: setTimeout(() => flush(id, assistant), BATCH_RULES.idleMs),
      deadline: timer?.deadline ?? setTimeout(() => flush(id, assistant), BATCH_RULES.maxMs),
    });
  }

  function translated(id: string, item: KhateerSegment) {
    change(id, ({ segments }) => { segments[item.id] = item; });
    return persist(id, item.id);
  }

  function resume(session: KhateerSession, segments: KhateerSegment[], assistant: KhateerAssistant) {
    const id = session.id;
    if (!running.has(id)) {
      const known = new Map<number, string[]>();
      for (const segment of segments) {
        const n = segment.batch_number;
        if (n && session.assistant_memory?.batches[n]?.status !== 'finished') {
          known.set(n, [...(known.get(n) ?? []), segment.id]);
        }
      }
      change(id, (state) => {
        const serverIds = new Set(segments.filter((segment) => segment.batch_number).map((segment) => segment.id));
        const restored: Job[] = [...known].sort(([a], [b]) => a - b).map(([number, ids]) => ({ number, ids }));
        for (const job of state.jobs) {
          const ids = job.ids.filter((segmentId) => !serverIds.has(segmentId));
          if (ids.length) restored.push({ ids, number: job.number });
        }
        state.jobs = restored;
        state.draft = state.draft.filter((segmentId) => !serverIds.has(segmentId));
      });
    }
    for (const pending of Object.values(read(id).segments)) void persist(id, pending.id).catch(() => undefined);
    flush(id, assistant);
  }

  const retry = (sessionId: string, assistant: KhateerAssistant) => {
    failed.delete(sessionId);
    for (const pending of Object.values(read(sessionId).segments)) void persist(sessionId, pending.id).catch(() => undefined);
    flush(sessionId, assistant);
  };
  const localSegments = (id: string) => Object.values(read(id).segments);
  const syncOriginals = async (id: string) => {
    await Promise.all(localSegments(id).map((segment) => persist(id, segment.id)));
  };
  return { capture, flush, translated, resume, retry, localSegments, syncOriginals };
}
