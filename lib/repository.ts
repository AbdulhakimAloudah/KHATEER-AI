import { supabase } from './supabase';
import { ensureSupabaseSession } from './cloud';
import type { AssistantMemory, AssistantSource } from './assistantTypes';
import { deletionJournal, pendingSessionIds, rememberDeletion } from './sessionPending';

export type KhateerAssistant = { id: string; name: string; description: string; duties: string; skills: string[]; builtin?: boolean };
export type KhateerSession = { id: string; owner_id: string; title: string; context: string; assistant_id: string; source_language: string; target_language: string; focus: string[]; summary: string; created_at: string; updated_at: string; assistant_memory?: AssistantMemory };
export type SessionDeletionTarget = Pick<KhateerSession, 'id' | 'owner_id'> | 'all';
export type KhateerSegment = { id: string; source_text: string; translation: string; explanation: string; created_at: string; batch_number?: number | null };
export type KhateerMessage = { id: string; role: 'user' | 'assistant'; content: string; created_at: string; assistant_meta?: { version?: number; reply_to?: string; sources?: AssistantSource[]; usage?: Record<string, number> } };

async function ownerId() {
  const session = await ensureSupabaseSession();
  if (!session?.user?.id) throw new Error('تعذّر تحديد مالك البيانات.');
  return session.user.id;
}
function check<T>(result: { data: T | null; error: { message: string } | null }): T {
  if (result.error) throw new Error(result.error.message);
  if (result.data === null) throw new Error('لم يرجع Supabase بيانات.');
  return result.data;
}

export function getAssistant(id: string, assistants: KhateerAssistant[]) {
  return assistants.find((item) => item.id === id) ?? assistants.find((item) => item.id === 'business') ?? {
    id: 'business', name: 'المساعد التجاري', description: 'خبير في التفاوض والشحن والأسعار', duties: '', skills: [], builtin: true,
  };
}

export async function listAssistants(): Promise<KhateerAssistant[]> {
  const user = await ownerId();
  const result = await supabase.from('khateer_assistants').select('id,name,description,duties,skills').eq('owner_id', user).order('created_at', { ascending: true });
  return (check(result) as Array<Omit<KhateerAssistant, 'builtin'>>).map((item) => ({ ...item, skills: item.skills ?? [], builtin: false }));
}
export async function addAssistant(item: Omit<KhateerAssistant, 'id' | 'builtin'>): Promise<KhateerAssistant> {
  const user = await ownerId();
  const result = await supabase.from('khateer_assistants').insert({ owner_id: user, name: item.name, description: item.description, duties: item.duties, skills: item.skills }).select('id,name,description,duties,skills').single();
  return { ...(check(result) as Omit<KhateerAssistant, 'builtin'>), builtin: false };
}
export async function listSessions(): Promise<KhateerSession[]> {
  const user = await ownerId();
  const result = await supabase.from('khateer_sessions').select('id,owner_id,title,context,assistant_id,source_language,target_language,focus,summary,created_at,updated_at').eq('owner_id', user).order('updated_at', { ascending: false });
  return (check(result) as KhateerSession[]).map((item) => ({ ...item, context: item.context ?? '', focus: item.focus ?? [], summary: item.summary ?? '' }));
}
export async function getSession(id: string): Promise<KhateerSession> {
  const user = await ownerId();
  return check(await supabase.from('khateer_sessions').select('*').eq('id', id).eq('owner_id', user).single()) as KhateerSession;
}

async function ownedSessionIds(owner: string, candidates: string[]) {
  const found = new Set<string>();
  for (let offset = 0; offset < candidates.length; offset += 75) {
    const rows = check(await supabase.from('khateer_sessions').select('id').eq('owner_id', owner)
      .in('id', candidates.slice(offset, offset + 75))) as { id: string }[];
    for (const { id } of rows) found.add(id);
  }
  return found;
}

async function deletionOwner() {
  const auth = await supabase.auth.getSession();
  if (auth.error) throw auth.error;
  return auth.data.session?.user.id;
}

export async function confirmedMissingSessions(owner: string): Promise<string[]> {
  const pending = deletionJournal(owner);
  if (!pending.length || await deletionOwner() !== owner) return [];
  const present = await ownedSessionIds(owner, pending);
  if (await deletionOwner() !== owner) return [];
  return pending.filter((id) => !present.has(id));
}

export async function deleteSavedSessions(target: SessionDeletionTarget, history: KhateerSession[]) {
  const owner = await deletionOwner();
  if (!owner) throw new Error('تعذّر التحقق من حسابك. افتح التطبيق مجدداً وحاول مرة أخرى.');
  if (target !== 'all' && target.owner_id !== owner) throw new Error('هذه الجلسة لا تتبع حسابك الحالي.');

  const ids = new Set<string>();
  if (target === 'all') {
    for (const session of history) if (session.owner_id === owner) ids.add(session.id);
    for (const id of deletionJournal(owner)) ids.add(id);
    const candidates = [...pendingSessionIds()].filter((id) => !ids.has(id));
    for (const id of await ownedSessionIds(owner, candidates)) ids.add(id);
  } else ids.add(target.id);

  // Record only ownership-verified IDs so an interrupted response can be reconciled on next launch.
  rememberDeletion(owner, [...ids]);
  const deletion = supabase.from('khateer_sessions').delete({ count: 'exact' }).eq('owner_id', owner);
  const { count, error } = await (target === 'all' ? deletion : deletion.eq('id', target.id));
  if (error || count === null || count === undefined || await deletionOwner() !== owner) {
    throw new Error('تحقق من الاتصال وحاول مرة أخرى.');
  }
  // Zero is an idempotent receipt for an already absent, previously verified session.
  return { owner, ids: [...ids], count };
}

export async function sealBatch(sessionId: string, segmentIds: string[]): Promise<number> {
  await ownerId();
  const result = check(await supabase.rpc('khateer_seal_batch', { p_session: sessionId, p_segments: segmentIds }));
  if (!Number.isInteger(result) || result < 1) throw new Error('تعذّر تثبيت رقم الدفعة.');
  return result;
}
export async function createSession(input: Pick<KhateerSession, 'title' | 'context' | 'assistant_id' | 'source_language' | 'target_language' | 'focus'>, id?: string): Promise<KhateerSession> {
  const user = await ownerId();
  if (id) {
    const result = await supabase.from('khateer_sessions').upsert({ id, owner_id: user, ...input }, { onConflict: 'id', ignoreDuplicates: true });
    if (result.error) throw new Error(result.error.message);
    return getSession(id);
  }
  const result = await supabase.from('khateer_sessions').insert({ owner_id: user, ...input }).select('*').single();
  return check(result) as KhateerSession;
}
export async function updateSession(id: string, patch: Partial<Pick<KhateerSession, 'summary' | 'title' | 'context'>>): Promise<void> {
  const user = await ownerId();
  const result = await supabase.from('khateer_sessions').update({ ...patch, updated_at: new Date().toISOString() }).eq('id', id).eq('owner_id', user);
  if (result.error) throw new Error(result.error.message);
}
export async function listSegments(sessionId: string): Promise<KhateerSegment[]> {
  const user = await ownerId();
  const rows: KhateerSegment[] = [];
  for (let offset = 0; ; offset += 500) {
    const result = await supabase.from('khateer_segments').select('id,source_text,translation,explanation,created_at,batch_number')
      .eq('session_id', sessionId).eq('owner_id', user).order('created_at', { ascending: true }).order('id', { ascending: true }).range(offset, offset + 499);
    const page = check(result) as KhateerSegment[];
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}
export async function addSegment(sessionId: string, item: KhateerSegment): Promise<void> {
  const user = await ownerId();
  const result = await supabase.from('khateer_segments').upsert({ ...item, session_id: sessionId, owner_id: user }, { onConflict: 'id', ignoreDuplicates: true });
  if (result.error) throw new Error(result.error.message);
  const update = await supabase.from('khateer_sessions').update({ updated_at: new Date().toISOString() }).eq('id', sessionId).eq('owner_id', user);
  if (update.error) throw new Error(update.error.message);
}
export async function updateSegment(sessionId: string, segmentId: string, patch: Pick<KhateerSegment, 'translation' | 'explanation'>): Promise<void> {
  const user = await ownerId();
  const result = await supabase.from('khateer_segments').update(patch).eq('id', segmentId).eq('session_id', sessionId).eq('owner_id', user);
  if (result.error) throw new Error(result.error.message);
}
export async function listMessages(sessionId: string): Promise<KhateerMessage[]> {
  const user = await ownerId();
  const rows: KhateerMessage[] = [];
  for (let offset = 0; ; offset += 500) {
    const result = await supabase.from('khateer_messages').select('id,role,content,created_at,assistant_meta')
      .eq('session_id', sessionId).eq('owner_id', user).order('created_at', { ascending: true }).order('id', { ascending: true }).range(offset, offset + 499);
    const page = check(result) as KhateerMessage[];
    rows.push(...page);
    if (page.length < 500) return rows;
  }
}
export async function addMessage(sessionId: string, item: KhateerMessage): Promise<void> {
  const user = await ownerId();
  const result = await supabase.from('khateer_messages').upsert({ ...item, session_id: sessionId, owner_id: user }, { onConflict: 'id', ignoreDuplicates: true });
  if (result.error) throw new Error(result.error.message);
}
