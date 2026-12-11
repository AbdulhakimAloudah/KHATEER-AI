import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import * as pcm from '../lib/dictationAudio.ts';
import * as queue from '../lib/qwenAudioQueue.ts';

const source = readFileSync(new URL('../lib/questionTranscription.ts', import.meta.url), 'utf8');
const script = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;

async function fixture() {
  let socket;
  let socketOpened;
  const opened = new Promise((resolve) => { socketOpened = resolve; });
  const events = [];
  class TestSocket {
    constructor() { socket = this; socketOpened(); }
    send(data) { events.push(JSON.parse(data)); }
    close() { this.closed = true; }
    emit(event) { this.onmessage({ data: JSON.stringify(event) }); }
  }
  const exports = {};
  vm.runInNewContext(script, {
    exports, WebSocket: TestSocket, setTimeout, clearTimeout,
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://example.com', EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'public' } },
    require: (name) => name === './dictationAudio' ? pcm : name === './qwenAudioQueue' ? queue :
      { ensureSupabaseSession: async () => ({ access_token: 'test' }) },
  });
  const handle = exports.openQuestionTranscription();
  void handle.result.catch(() => {});
  await opened;
  return { handle, socket, events };
}

test('streams before confirmation, drains ordered frames and displays only final results', async (t) => {
  const { handle, socket, events } = await fixture();
  t.after(handle.cancel);
  handle.append('first');
  socket.emit({ type: 'session.updated' });
  assert.equal(events.length, 0);
  socket.emit({ type: 'session.created' });
  assert.equal(events[0].type, 'session.update');
  assert.equal(events[0].session.input_audio_transcription, undefined);
  handle.append('second');
  socket.emit({ type: 'session.updated' });
  socket.emit({ type: 'session.updated' });
  assert.deepEqual(events.slice(1).map(({ audio }) => audio), ['first', 'second']);
  for (const id of ['first', 'second']) socket.emit({ type: 'conversation.item.created', item: { id, role: 'user' } });
  socket.emit({ type: 'conversation.item.input_audio_transcription.text', item_id: 'first', text: 'wrong partial' });
  handle.append('tail');
  handle.finish();
  handle.finish();
  assert.equal(events.at(-2).audio, 'tail');
  assert.equal(events.filter(({ type }) => type === 'session.finish').length, 1);
  socket.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'second', transcript: '你好' });
  socket.emit({ type: 'conversation.item.input_audio_transcription.completed', item_id: 'first', transcript: 'مرحبا API' });
  socket.emit({ type: 'session.finished' });
  assert.equal(await handle.result, 'مرحبا API 你好');
});

test('confirmation during setup sends every buffered frame before finishing', async (t) => {
  const { handle, socket, events } = await fixture();
  t.after(handle.cancel);
  handle.append('short');
  handle.finish();
  socket.emit({ type: 'session.created' });
  socket.emit({ type: 'session.updated' });
  for (let attempt = 0; attempt < 20 && events.at(-1).type !== 'session.finish'; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.equal(events.at(-1).type, 'session.finish');
  assert.equal(events[1].audio, 'short');
  assert.equal(events.filter(({ type }) => type === 'input_audio_buffer.append').length, 11);
});

test('cancellation discards buffered audio and ignores late server events', async () => {
  const { handle, socket, events } = await fixture();
  handle.append('private audio');
  socket.emit({ type: 'session.created' });
  handle.cancel();
  socket.emit({ type: 'session.updated' });
  assert.equal(socket.closed, true);
  assert.deepEqual(events.map(({ type }) => type), ['session.update']);
  await assert.rejects(handle.result, /أُلغي/);
});

test('an interrupted socket cannot turn a partial result into a completed dictation', async () => {
  const { handle, socket } = await fixture();
  socket.emit({ type: 'session.created' });
  socket.emit({ type: 'session.updated' });
  socket.emit({ type: 'conversation.item.input_audio_transcription.text', item_id: 'short', text: 'partial only' });
  socket.onerror();
  await assert.rejects(handle.result, /تعذّر/);
});
