import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as pcm from '../lib/dictationAudio.ts';

test('waits for the model, enables automatic language detection, and returns the final verbatim text', async (t) => {
  let socket;
  let open;
  const socketReady = new Promise((resolve) => { open = resolve; });
  const frames = [];
  class TestSocket {
    constructor() { socket = this; open(); }
    send(data) { frames.push(JSON.parse(data)); }
    close() {}
    emit(event) { return this.onmessage({ data: JSON.stringify(event) }); }
  }
  const exports = {};
  const source = readFileSync(new URL('../lib/questionTranscription.ts', import.meta.url), 'utf8');
  const script = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(script, {
    exports, WebSocket: TestSocket, setTimeout, clearTimeout, Uint8Array,
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://example.com', EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'public' } },
    require: (name) => name === './dictationAudio' ? pcm :
      { ensureSupabaseSession: async () => ({ access_token: 'test' }) },
  });
  const controller = new AbortController();
  t.after(() => controller.abort());
  const output = exports.transcribeQuestion(['abcd'], controller.signal);
  void output.catch(() => {});
  await socketReady;
  await socket.emit({ type: 'session.updated' });
  assert.equal(frames.length, 0);
  await socket.emit({ type: 'session.created' });
  assert.equal(frames[0].type, 'session.update');
  assert.equal(frames[0].session.input_audio_transcription, undefined);
  await socket.emit({ type: 'session.updated' });
  assert.equal(frames.filter((event) => event.type === 'input_audio_buffer.append' && event.audio === 'abcd').length, 1);
  assert.equal(frames.at(-1).type, 'session.finish');
  for (const id of ['first', 'second']) await socket.emit({ type: 'conversation.item.created', item: { id, role: 'user' } });
  await socket.emit({ type: 'conversation.item.input_audio_transcription.text', item_id: 'first', text: 'wrong partial' });
  await socket.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'second', transcript: '你好' });
  await socket.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'first', transcript: 'مرحبا API' });
  await socket.emit({ type: 'session.finished' });
  assert.equal(await output, 'مرحبا API 你好');
});
