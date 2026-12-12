import { ensureSupabaseSession } from './cloud';
import { addMessage, addSegment, createSession, updateSegment, updateSession, type KhateerMessage, type KhateerSegment, type KhateerSession } from './repository';
import { deletionJournal, directPendingKey, pendingSessionIds } from './sessionPending';

type Pending = {
  session: KhateerSession;
  create: boolean;
  segments: KhateerSegment[];
  messages: KhateerMessage[];
};
const syncing = new Map<string, Promise<void>>();

export function readDirectPending(id: string): Pending | null {
  try { return JSON.parse(localStorage.getItem(directPendingKey(id)) ?? 'null'); }
  catch { return null; }
}

export function pendingDirectSessions(owner: string) {
  return [...pendingSessionIds()].map(readDirectPending)
    .filter((item): item is Pending => item?.session.owner_id === owner && !deletionJournal(owner).includes(item.session.id))
    .map(({ session }) => session);
}

export function mergeDirectRows<T extends { id: string; created_at: string }>(saved: T[], pending: T[]) {
  return [...new Map([...saved, ...pending].map((item) => [item.id, item])).values()]
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
}

export function stageDirect(session: KhateerSession, create: boolean, segments: KhateerSegment[], messages: KhateerMessage[]) {
  const current = readDirectPending(session.id);
  if (deletionJournal(session.owner_id).includes(session.id)) return;
  localStorage.setItem(directPendingKey(session.id), JSON.stringify({
    session, create: current?.create ?? create,
    segments: mergeDirectRows(current?.segments ?? [], segments),
    messages: mergeDirectRows(current?.messages ?? [], messages),
  } satisfies Pending));
}

export function syncDirect(id: string) {
  const existing = syncing.get(id);
  if (existing) return existing;
  const job = (async () => {
    const owner = (await ensureSupabaseSession())?.user.id;
    const key = directPendingKey(id);
    for (;;) {
      const serialized = localStorage.getItem(key);
      const record = readDirectPending(id);
      if (!record || !owner || record.session.owner_id !== owner || deletionJournal(owner).includes(id)) return;
      if (record.create) {
        const { title, context, assistant_id, source_language, target_language, focus } = record.session;
        await createSession({ title, context, assistant_id, source_language, target_language, focus }, id);
        // Mark the parent durable before any child is uploaded so a later retry never recreates it.
        const latest = readDirectPending(id);
        if (!latest || deletionJournal(owner).includes(id)) return;
        latest.create = false;
        localStorage.setItem(key, JSON.stringify(latest));
        continue;
      }
      for (const segment of record.segments) {
        await addSegment(id, segment);
        if (segment.translation) {
          await updateSegment(id, segment.id, { translation: segment.translation, explanation: segment.explanation });
        }
      }
      for (const message of record.messages) await addMessage(id, message);
      if (record.messages.length && !record.segments.length) await updateSession(id, {});
      if (serialized === localStorage.getItem(key)) {
        localStorage.removeItem(key);
        return;
      }
    }
  })().finally(() => syncing.delete(id));
  syncing.set(id, job);
  return job;
}

export async function waitForDirectSync(ids?: string[]) {
  await Promise.allSettled(ids ? ids.flatMap((id) => syncing.get(id) ?? []) : [...syncing.values()]);
}
