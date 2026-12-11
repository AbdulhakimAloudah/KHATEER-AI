import { supabase } from './supabase';
import { fetch as expoFetch } from 'expo/fetch';
import type { KhateerAssistant, KhateerMessage } from './repository';
import type { AssistantMemory } from './assistantTypes';
import { readSse } from '../supabase/functions/_shared/sse';
import { questionSearchKey } from './sessionPending';

function requireActive(signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('حُذفت الجلسة.');
}

export async function ensureSupabaseSession() {
  const current = await supabase.auth.getSession();
  if (current.error) throw current.error;
  if (current.data.session) return current.data.session;
  const anonymous = await supabase.auth.signInAnonymously();
  if (anonymous.error) throw new Error(`تعذّر إنشاء جلسة آمنة: ${anonymous.error.message}`);
  return anonymous.data.session;
}

type AssistantPayload = {
  mode: 'question' | 'summary';
  question?: string;
  transcript: string;
  context?: string;
  assistant?: KhateerAssistant;
  history?: Array<{ role: 'user' | 'assistant'; content: string }>;
};

export async function assistantRequest(payload: AssistantPayload, signal?: AbortSignal): Promise<string> {
  const data = await invokeAssistant<{ answer?: string }>(payload, signal);
  if (typeof data?.answer !== 'string') throw new Error('أعاد المساعد رداً غير مكتمل.');
  return data.answer;
}

async function invokeAssistant<T>(payload: object, signal?: AbortSignal): Promise<T> {
  requireActive(signal);
  const { data, error } = await supabase.functions.invoke<T>('assistant', { body: payload, signal });
  if (error) {
    if (error.context instanceof Response) {
      const detail = await error.context.json().catch(() => null) as { error?: string } | null;
      throw new Error(detail?.error ?? error.message);
    }
    throw error;
  }
  if (!data) throw new Error('أعاد المساعد رداً غير مكتمل.');
  return data;
}

export const analyzeSavedBatch = (sessionId: string, batchNumber: number, assistant: KhateerAssistant, signal?: AbortSignal) =>
  invokeAssistant<{ memory: AssistantMemory; usage: Record<string, number> }>({ mode: 'analyze_saved', sessionId, batchNumber, assistant }, signal);
type SavedAnswerPage = { reply?: KhateerMessage; nextOffset?: number; usage: Record<string, number> };

async function streamAnswerPage(payload: object, onDraft: (text: string) => void, signal?: AbortSignal): Promise<SavedAnswerPage> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const session = await ensureSupabaseSession();
  requireActive(signal);
  if (!url || !key || !session?.access_token) throw new Error('تعذّر إنشاء اتصال آمن.');
  const response = await expoFetch(`${url}/functions/v1/assistant`, {
    method: 'POST',
    signal,
    headers: { apikey: key, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
    body: JSON.stringify({ ...payload, stream: true }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `تعذّر الاتصال بالمساعد (${response.status}).`);
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream')) return await response.json() as SavedAnswerPage;
  if (!response.body) throw new Error('تعذّر بدء بث الإجابة.');
  const outcome: { page?: SavedAnswerPage } = {};
  await readSse(response.body, ({ event, data }) => {
    requireActive(signal);
    if (event === 'draft') {
      const { text } = JSON.parse(data);
      if (typeof text === 'string') onDraft(text);
    } else if (event === 'result') {
      outcome.page = JSON.parse(data) as SavedAnswerPage;
    } else if (event === 'failure') {
      throw new Error(JSON.parse(data).error ?? 'تعذّر إكمال إجابة المساعد.');
    }
  });
  if (!outcome.page) throw new Error('انقطع بث الإجابة قبل اكتماله. يمكنك إعادة المحاولة.');
  return outcome.page;
}

export async function askSavedQuestion(sessionId: string, questionId: string, assistant: KhateerAssistant, onDraft: (text: string) => void, signal?: AbortSignal) {
  requireActive(signal);
  const key = questionSearchKey(sessionId, questionId);
  let searchOffset = Number(localStorage.getItem(key) ?? '0');
  while (true) {
    const data = await streamAnswerPage({
      mode: 'question_saved', sessionId, questionId, assistant, searchOffset,
    }, onDraft, signal);
    requireActive(signal);
    if (data.reply?.role === 'assistant' && typeof data.reply.content === 'string'
      && data.reply.assistant_meta?.reply_to === questionId) {
      localStorage.removeItem(key);
      return { reply: data.reply };
    }
    if (typeof data.nextOffset !== 'number' || !Number.isSafeInteger(data.nextOffset) || data.nextOffset <= searchOffset) {
      throw new Error('تعذّر متابعة البحث في الجلسة.');
    }
    searchOffset = data.nextOffset;
    onDraft('');
    localStorage.setItem(key, String(searchOffset));
  }
}

type Interpretation = {
  text: string;
  transcript: string;
  context: string;
  assistant: KhateerAssistant;
  sourceLanguage: string;
  targetLanguage: string;
  focus: string[];
  translationOnly?: boolean;
};
type InterpretationResult = { translation: string; explanation: string };

function splitInterpretation(value: string): InterpretationResult {
  const marker = /(?:\r?\n)?(?:شرح|الشرح)\s*[:：]/u;
  const match = marker.exec(value);
  if (!match || match.index < 1) return { translation: value.trim(), explanation: '' };
  return { translation: value.slice(0, match.index).trim(), explanation: value.slice(match.index + match[0].length).trim() };
}

export async function streamInterpretation(input: Interpretation, onUpdate: (translation: string, explanation: string, complete?: boolean) => void, signal?: AbortSignal): Promise<InterpretationResult> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('إعداد اتصال Supabase غير مكتمل.');
  const session = await ensureSupabaseSession();
  requireActive(signal);
  if (!session?.access_token) throw new Error('تعذّر إنشاء اتصال آمن.');
  const fetchInterpretation = input.translationOnly ? expoFetch : fetch;
  const response = await fetchInterpretation(`${url}/functions/v1/assistant`, {
    method: 'POST',
    signal,
    headers: { apikey: key, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
    body: JSON.stringify({ mode: 'interpret', ...input, stream: true }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `تعذّر الاتصال بالمساعد (${response.status}).`);
  }

  let generated = '';
  let finished = false;
  let terminalReason: string | undefined;
  const decoder = new TextDecoder();
  let pending = '';
  const consume = (chunk: string) => {
    pending += chunk;
    const blocks = pending.split(/\r?\n\r?\n/);
    pending = blocks.pop() ?? '';
    for (const block of blocks) {
      for (const line of block.split(/\r?\n/)) {
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') { finished = true; continue; }
        if (!data) continue;
        try {
          const json = JSON.parse(data);
          if (json.error) throw new Error(json.error.message ?? 'تعذّر تحليل الكلام.');
          const reason = json.choices?.[0]?.finish_reason;
          if (typeof reason === 'string') {
            terminalReason = reason;
            if (reason === 'stop') finished = true;
          }
          const content = json.choices?.[0]?.delta?.content;
          if (typeof content === 'string') {
            generated += content;
            const sections = input.translationOnly ? { translation: generated, explanation: '' } : splitInterpretation(generated);
            onUpdate(sections.translation, sections.explanation);
          }
        } catch (error) {
          if (error instanceof Error && !error.message.startsWith('Unexpected token') && !(error instanceof SyntaxError)) throw error;
        }
      }
    }
  };

  if (response.headers.get('content-type')?.includes('application/json')) {
    const parsed = await response.json() as { translation?: string; explanation?: string; error?: string };
    if (parsed.error) throw new Error(parsed.error);
    const result = { translation: parsed.translation ?? '', explanation: parsed.explanation ?? '' };
    onUpdate(result.translation, result.explanation, true);
    return result;
  }
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode());
    if (pending.trim()) consume(`${pending}\n\n`);
  } else {
    const raw = await response.text();
    if (raw.trim().startsWith('{')) {
      const parsed = JSON.parse(raw) as { translation?: string; explanation?: string; error?: string };
      if (parsed.error) throw new Error(parsed.error);
      const result = { translation: parsed.translation ?? '', explanation: parsed.explanation ?? '' };
      onUpdate(result.translation, result.explanation, true);
      return result;
    }
    consume(`${raw}\n\n`);
  }
  if (input.translationOnly && (!finished || (terminalReason && terminalReason !== 'stop'))) {
    throw new Error('انقطع بث الترجمة قبل اكتماله.');
  }
  const result = input.translationOnly ? { translation: generated.trim(), explanation: '' } : splitInterpretation(generated);
  if (!result.translation.trim()) throw new Error('لم يرجع المساعد ترجمة. تحقق من الإنترنت وحاول مجدداً.');
  return result;
}
