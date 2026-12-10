import { analyzeSavedBatch } from './cloud';
import { addSegment, sealBatch, updateSegment, type KhateerAssistant, type KhateerSegment, type KhateerSession } from './repository';
import { BATCH_RULES, type AssistantMemory } from './assistantTypes';
import { batchStorageKey } from './sessionPending';

type Job = { ids: string[]; number?: number };
type Pending = { segments: Record<string, KhateerSegment>; draft: string[]; jobs: Job[] };
type Callbacks = {
  onNumber: (sessionId: string, ids: string[], number: number) => void;
  onMemory: (sessionId: string, memory: AssistantMemory) => void;
  onError: (sessionId: string, message: string) => void;
};

const empty = (): Pending => ({ segments: {}, draft: [], jobs: [] });
const read = (id: string): Pending => JSON.parse(localStorage.getItem(batchStorageKey(id)) ?? 'null') ?? empty();
function change(id: string, edit: (value: Pending) => void) {
  const state = read(id);
  edit(state);
  if (state.draft.length || state.jobs.length || Object.keys(state.segments).length) {
    localStorage.setItem(batchStorageKey(id), JSON.stringify(state));
  } else {
    localStorage.removeItem(batchStorageKey(id));
  }
}

type Timers = { idle: ReturnType<typeof setTimeout>; deadline: ReturnType<typeof setTimeout> };

export function createAssistantBatches(callbacks: Callbacks) {
  const timers = new Map<string, Timers>();
  const running = new Set<string>();
  const failed = new Set<string>();
  const writes = new Map<string, Promise<void>>();
  const savedOriginals = new Map<string, Set<string>>();
  const controllers = new Map<string, AbortController>();
  const discarded = new Set<string>();
  const isDiscarded = (id: string) => discarded.has(id);

  function signal(id: string) {
    if (isDiscarded(id)) throw new Error('حُذفت الجلسة.');
    const existing = controllers.get(id);
    if (existing) return existing.signal;
    const controller = new AbortController();
    controllers.set(id, controller);
    return controller.signal;
  }

  function clearTimers(id: string) {
    const timer = timers.get(id);
    if (!timer) return;
    clearTimeout(timer.idle);
    clearTimeout(timer.deadline);
    timers.delete(id);
  }

  function discard(id: string) {
    discarded.add(id);
    controllers.get(id)?.abort();
    controllers.delete(id);
    clearTimers(id);
    failed.delete(id);
    savedOriginals.delete(id);
  }

  function persist(sessionId: string, segmentId: string) {
    const previous = writes.get(segmentId) ?? Promise.resolve();
    const write = previous.catch(() => undefined).then(async () => {
      if (isDiscarded(sessionId)) return;
      const segment = read(sessionId).segments[segmentId];
      if (!segment) return;
      const saved = savedOriginals.get(sessionId) ?? new Set<string>();
      savedOriginals.set(sessionId, saved);
      if (!saved.has(segmentId)) {
        await addSegment(sessionId, segment);
        if (isDiscarded(sessionId)) return;
        saved.add(segmentId);
      }
      if (segment.translation) await updateSegment(sessionId, segment.id, {
        translation: segment.translation, explanation: segment.explanation,
      });
      if (isDiscarded(sessionId)) return;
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
    if (isDiscarded(sessionId) || running.has(sessionId) || failed.has(sessionId)) return;
    running.add(sessionId);
    try {
      while (!isDiscarded(sessionId)) {
        const job = read(sessionId).jobs[0];
        if (!job) break;
        await Promise.all(job.ids.map((id) => persist(sessionId, id)));
        if (isDiscarded(sessionId)) return;
        const number = job.number ?? await sealBatch(sessionId, job.ids);
        if (isDiscarded(sessionId)) return;
        change(sessionId, ({ jobs }) => { jobs[0].number = number; });
        callbacks.onNumber(sessionId, job.ids, number);
        const { memory } = await analyzeSavedBatch(sessionId, number, assistant, signal(sessionId));
        if (isDiscarded(sessionId)) return;
        change(sessionId, ({ jobs }) => { jobs.shift(); });
        callbacks.onMemory(sessionId, memory);
      }
    } catch (error) {
      if (isDiscarded(sessionId)) return;
      failed.add(sessionId);
      callbacks.onError(sessionId, error instanceof Error ? error.message : 'تعذّر تحليل الدفعة.');
    } finally {
      running.delete(sessionId);
    }
  }

  function flush(id: string, assistant: KhateerAssistant) {
    if (isDiscarded(id)) return;
    clearTimers(id);
    change(id, (state) => {
      while (state.draft.length) state.jobs.push({ ids: state.draft.splice(0, BATCH_RULES.maxSegments) });
    });
    void drain(id, assistant);
  }

  function capture(id: string, segment: KhateerSegment, assistant: KhateerAssistant) {
    if (isDiscarded(id)) return;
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

  async function translated(id: string, item: KhateerSegment) {
    if (isDiscarded(id)) return;
    change(id, ({ segments }) => { segments[item.id] = item; });
    return persist(id, item.id);
  }

  function resume(session: KhateerSession, segments: KhateerSegment[], assistant: KhateerAssistant) {
    const id = session.id;
    if (isDiscarded(id)) return;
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
    if (isDiscarded(sessionId)) return;
    failed.delete(sessionId);
    for (const pending of Object.values(read(sessionId).segments)) void persist(sessionId, pending.id).catch(() => undefined);
    flush(sessionId, assistant);
  };
  const localSegments = (id: string) => isDiscarded(id) ? [] : Object.values(read(id).segments);
  const syncOriginals = async (id: string) => {
    await Promise.all(localSegments(id).map((segment) => persist(id, segment.id)));
  };
  return { capture, flush, translated, resume, retry, localSegments, syncOriginals, signal, isDiscarded, discard };
}
