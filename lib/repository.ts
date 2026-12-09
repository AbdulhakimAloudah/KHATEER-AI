import { supabase } from './supabase';
import { ensureSupabaseSession } from './cloud';

export type KhateerAssistant = { id: string; name: string; description: string; duties: string; skills: string[]; builtin?: boolean };
export type KhateerSession = { id: string; title: string; context: string; assistant_id: string; source_language: string; target_language: string; focus: string[]; summary: string; created_at: string; updated_at: string };
export type KhateerSegment = { id: string; source_text: string; translation: string; explanation: string; created_at: string };
export type KhateerMessage = { id: string; role: 'user' | 'assistant'; content: string; created_at: string };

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
  const result = await supabase.from('khateer_sessions').select('*').eq('owner_id', user).order('updated_at', { ascending: false });
  return (check(result) as KhateerSession[]).map((item) => ({ ...item, context: item.context ?? '', focus: item.focus ?? [], summary: item.summary ?? '' }));
}
export async function createSession(input: Pick<KhateerSession, 'title' | 'context' | 'assistant_id' | 'source_language' | 'target_language' | 'focus'>): Promise<KhateerSession> {
  const user = await ownerId();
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
  const result = await supabase.from('khateer_segments').select('id,source_text,translation,explanation,created_at').eq('session_id', sessionId).eq('owner_id', user).order('created_at', { ascending: true });
  return check(result) as KhateerSegment[];
}
export async function addSegment(sessionId: string, item: KhateerSegment): Promise<void> {
  const user = await ownerId();
  const result = await supabase.from('khateer_segments').insert({ ...item, session_id: sessionId, owner_id: user });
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
  const result = await supabase.from('khateer_messages').select('id,role,content,created_at').eq('session_id', sessionId).eq('owner_id', user).order('created_at', { ascending: true });
  return check(result) as KhateerMessage[];
}
export async function addMessage(sessionId: string, item: KhateerMessage): Promise<void> {
  const user = await ownerId();
  const result = await supabase.from('khateer_messages').insert({ ...item, session_id: sessionId, owner_id: user });
  if (result.error) throw new Error(result.error.message);
}
