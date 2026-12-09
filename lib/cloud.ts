import { supabase } from './supabase';
import type { KhateerAssistant } from './repository';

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

export async function assistantRequest(payload: AssistantPayload): Promise<string> {
  const { data, error } = await supabase.functions.invoke<{ answer?: string; error?: string }>('assistant', { body: payload });
  if (error) {
    if (error.context instanceof Response) {
      const detail = await error.context.json().catch(() => null) as { error?: string } | null;
      throw new Error(detail?.error ?? error.message);
    }
    throw error;
  }
  if (typeof data?.answer !== 'string') throw new Error(data?.error ?? 'أعاد المساعد رداً غير مكتمل.');
  return data.answer;
}

type Interpretation = {
  text: string;
  transcript: string;
  context: string;
  assistant: KhateerAssistant;
  sourceLanguage: string;
  targetLanguage: string;
  focus: string[];
};
type InterpretationResult = { translation: string; explanation: string };

function splitInterpretation(value: string): InterpretationResult {
  const marker = /(?:\r?\n)?(?:شرح|الشرح)\s*[:：]/u;
  const match = marker.exec(value);
  if (!match || match.index < 1) return { translation: value.trim(), explanation: '' };
  return { translation: value.slice(0, match.index).trim(), explanation: value.slice(match.index + match[0].length).trim() };
}

export async function streamInterpretation(input: Interpretation, onUpdate: (translation: string, explanation: string) => void): Promise<InterpretationResult> {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const key = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) throw new Error('إعداد اتصال Supabase غير مكتمل.');
  const session = await ensureSupabaseSession();
  if (!session?.access_token) throw new Error('تعذّر إنشاء اتصال آمن.');
  const response = await fetch(`${url}/functions/v1/assistant`, {
    method: 'POST',
    headers: { apikey: key, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
    body: JSON.stringify({ mode: 'interpret', ...input, stream: true }),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null;
    throw new Error(body?.error ?? `تعذّر الاتصال بالمساعد (${response.status}).`);
  }

  let generated = '';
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
        if (!data || data === '[DONE]') continue;
        try {
          const json = JSON.parse(data);
          if (json.error) throw new Error(json.error.message ?? 'تعذّر تحليل الكلام.');
          const content = json.choices?.[0]?.delta?.content;
          if (typeof content === 'string') {
            generated += content;
            const sections = splitInterpretation(generated);
            onUpdate(sections.translation, sections.explanation);
          }
        } catch (error) {
          if (error instanceof Error && !error.message.startsWith('Unexpected token') && !(error instanceof SyntaxError)) throw error;
        }
      }
    }
  };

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
      onUpdate(result.translation, result.explanation);
      return result;
    }
    consume(`${raw}\n\n`);
  }
  const result = splitInterpretation(generated);
  if (!result.translation.trim()) throw new Error('لم يرجع المساعد ترجمة. تحقق من الإنترنت وحاول مجدداً.');
  return result;
}
