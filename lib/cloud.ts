import { supabase } from './supabase';

export async function ensureSupabaseSession() {
  const current = await supabase.auth.getSession();
  if (current.error) throw current.error;
  if (current.data.session) return current.data.session;

  const anonymous = await supabase.auth.signInAnonymously();
  if (anonymous.error) {
    throw new Error(`تعذّر إنشاء جلسة اتصال آمنة: ${anonymous.error.message}`);
  }
  return anonymous.data.session;
}

export async function callAssistant<T>(body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>('assistant', { body });
  if (error) {
    const context = error.context;
    if (context instanceof Response) {
      const payload = await context.json().catch(() => null) as { error?: string } | null;
      throw new Error(payload?.error ?? error.message);
    }
    throw error;
  }
  return data as T;
}

export function createAsrSocket(accessToken: string) {
  const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const publishableKey = process.env.EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !publishableKey) throw new Error('إعداد اتصال Supabase غير مكتمل.');

  const socketUrl = `${url.replace(/^https:/, 'wss:').replace(/^http:/, 'ws:')}/functions/v1/qwen-asr`;
  type NativeSocketConstructor = new (
    url: string,
    protocols?: string | string[],
    options?: { headers: Record<string, string> },
  ) => WebSocket;
  const NativeSocket = WebSocket as unknown as NativeSocketConstructor;
  return new NativeSocket(socketUrl, [], {
    headers: {
      apikey: publishableKey,
      Authorization: `Bearer ${accessToken}`,
    },
  });
}

export function encodeBase64(buffer: ArrayBuffer) {
  const bytes = new Uint8Array(buffer);
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index];
    const hasB = index + 1 < bytes.length;
    const hasC = index + 2 < bytes.length;
    const b = hasB ? bytes[index + 1] : 0;
    const c = hasC ? bytes[index + 2] : 0;
    output += alphabet[a >> 2];
    output += alphabet[((a & 3) << 4) | (b >> 4)];
    output += hasB ? alphabet[((b & 15) << 2) | (c >> 6)] : '=';
    output += hasC ? alphabet[c & 63] : '=';
  }
  return output;
}
