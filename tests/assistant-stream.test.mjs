import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, modules = {}, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, require: (name) => modules[name], URLSearchParams, Response, TextDecoder, TextEncoder, ReadableStream,
    AbortSignal, AbortController, crypto, Error, setInterval, clearInterval, ...globals,
  });
  return exports;
}

const sse = load('../supabase/functions/_shared/sse.ts');
const preview = load('../supabase/functions/assistant/answer-preview.ts');
const sessionId = '11111111-1111-4111-8111-111111111111';
const questionId = '22222222-2222-4222-8222-222222222222';
const quote = 'السعر 20 يواناً';
const encoder = new TextEncoder();
const providerEvent = (part, finish = null) => 'data: ' + JSON.stringify({ choices: [{ delta: { content: part }, finish_reason: finish }] }) + '\n\n';

function fixture() {
  const replies = [];
  const upstreams = [];
  let handler;
  const route = async (address, options) => {
    const url = new URL(address);
    const q = url.searchParams;
    if (url.pathname === '/auth/v1/user') return options.headers.Authorization === 'Bearer session'
      ? Response.json({ id: 'owner' }) : Response.json({}, { status: 401 });
    if (url.hostname === 'api.deepseek.com') {
      assert.equal(JSON.parse(options.body).stream, true);
      return new Response(new ReadableStream({ start(controller) { upstreams.push(controller); } }));
    }
    if (url.pathname.endsWith('/khateer_sessions')) return Response.json([{
      owner_id: 'owner', title: 'لقاء', context: '', focus: [], assistant_memory: { revision: 0, facts: [], batches: {}, summary: '' },
    }]);
    if (url.pathname.endsWith('/khateer_segments')) return Response.json([{
      id: 'segment-a', batch_number: 2, source_text: '价格是20元', translation: quote, created_at: '2026-12-10T10:00:00Z',
    }]);
    assert.ok(url.pathname.endsWith('/khateer_messages'));
    if (options.method === 'POST') {
      const row = JSON.parse(options.body);
      replies.push(row);
      return Response.json([row]);
    }
    if (q.has('assistant_meta->>reply_to')) return Response.json(replies);
    return Response.json([{ id: questionId, role: 'user', content: 'كم السعر؟', created_at: '2026-12-10T11:00:00Z', assistant_meta: {} }]);
  };
  const globals = {
    fetch: route,
    Deno: {
      env: { get: (name) => name === 'SUPABASE_URL' ? 'https://db.test' : 'mock-key' },
      serve: (callback) => { handler = callback; },
    },
  };
  const saved = load('../supabase/functions/assistant/session-memory.ts', {}, globals);
  load('../supabase/functions/assistant/index.ts', {
    './session-memory.ts': saved, '../_shared/sse.ts': sse, './answer-preview.ts': preview,
  }, globals);
  const open = (authorization = 'Bearer session') => handler(new Request('https://db.test/functions/v1/assistant', {
    method: 'POST', headers: { apikey: 'client', ...(authorization ? { Authorization: authorization } : {}) },
    body: JSON.stringify({ mode: 'question_saved', sessionId, questionId, stream: true }),
  }));
  const upstream = async (index) => {
    for (let i = 0; !upstreams[index] && i < 20; i += 1) await new Promise(setImmediate);
    assert.ok(upstreams[index], 'Expected an open provider stream');
    return upstreams[index];
  };
  return { open, upstream, replies };
}

test('publishable key without a valid Auth session cannot open a provider request', async () => {
  const f = fixture();
  assert.equal((await f.open('')).status, 401);
  assert.equal((await f.open('Bearer publishable-key')).status, 401);
  assert.deepEqual(f.replies, []);
});

test('answer preview handles split unicode and never exposes source JSON', () => {
  const prefix = '{"status":"grounded","answer":"';
  assert.equal(preview.answerPreview(prefix + 'السعر \\u06'), 'السعر ');
  assert.equal(preview.answerPreview(prefix + 'السعر \\u0662","sources":[{}]}'), 'السعر ٢');
  assert.equal(preview.answerPreview('{"status":"need_more","answer":"untrusted'), '');
});

test('edge publishes draft before completion, then persists one answer with real sources', async () => {
  const f = fixture();
  const response = await f.open();
  assert.match(response.headers.get('content-type'), /text\/event-stream/);
  const provider = await f.upstream(0);
  let announce;
  const firstDraft = new Promise((resolve) => { announce = resolve; });
  const events = [];
  const reading = sse.readSse(response.body, (event) => {
    events.push(event);
    if (event.event === 'draft') announce(JSON.parse(event.data).text);
  });
  provider.enqueue(encoder.encode(providerEvent('{"status":"grounded","answer":"السعر ')));
  assert.equal(await Promise.race([firstDraft, reading.then(() => undefined)]), 'السعر ');
  assert.equal(f.replies.length, 0);
  provider.enqueue(encoder.encode(providerEvent('20 يواناً","sources":[{"segment_id":"segment-a","quote":"' + quote + '","batch_number":999}]}', 'stop')));
  provider.close();
  await reading;
  const result = JSON.parse(events.at(-1).data);
  assert.equal(events.at(-1).event, 'result');
  assert.equal(result.reply.assistant_meta.sources[0].batch_number, 2);
  assert.equal(f.replies.length, 1);
  const same = await f.open();
  await sse.readSse(same.body, (event) => assert.equal(JSON.parse(event.data).reply.id, result.reply.id));
  assert.equal(f.replies.length, 1);
});

test('interrupted provider stream signals failure and leaves the question without a saved reply', async () => {
  const f = fixture();
  const response = await f.open();
  const provider = await f.upstream(0);
  const events = [];
  const reading = sse.readSse(response.body, (event) => events.push(event.event));
  provider.enqueue(encoder.encode(providerEvent('{"status":"grounded","answer":"السعر ')));
  provider.close();
  await reading;
  assert.deepEqual(events, ['draft', 'failure']);
  assert.equal(f.replies.length, 0);
});

test('the app receives translation and question drafts on independent open streams', async () => {
  const streams = new Map();
  const storage = new Map();
  const { askSavedQuestion, streamInterpretation } = load('../lib/cloud.ts', {
    './supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'session' } } }) } } },
    './sessionPending': load('../lib/sessionPending.ts'),
    '../supabase/functions/_shared/sse': sse,
    'expo/fetch': { fetch: async (_, options) => {
      const { mode } = JSON.parse(options.body);
      return new Response(new ReadableStream({ start(controller) { streams.set(mode, controller); } }), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    } },
  }, {
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://db.test', EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'key' } },
    localStorage: { getItem: (key) => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) },
  });
  const drafts = [];
  const translated = [];
  const question = askSavedQuestion(sessionId, questionId, {}, (value) => drafts.push(value));
  const translation = streamInterpretation({ text: '你好', translationOnly: true }, (value) => translated.push(value));
  await new Promise(setImmediate);
  assert.equal(streams.size, 2);
  const voice = streams.get('interpret');
  const chat = streams.get('question_saved');
  const write = (event, data) => chat.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n'));
  write('draft', { text: 'السعر' });
  voice.enqueue(encoder.encode(providerEvent('مرحباً')));
  await new Promise(setImmediate);
  assert.deepEqual(drafts, ['السعر']);
  assert.deepEqual(translated, ['مرحباً']);
  voice.enqueue(encoder.encode(providerEvent('', 'stop')));
  voice.close();
  assert.equal((await translation).translation, 'مرحباً');
  write('result', { reply: { id: 'reply', role: 'assistant', content: quote, assistant_meta: { reply_to: questionId } } });
  chat.close();
  assert.equal((await question).reply.content, quote);
});

test('a late answer page after deletion cannot save its search cursor or request another page', async () => {
  const controller = new AbortController();
  const writes = [];
  let requests = 0;
  let respond;
  const { askSavedQuestion } = load('../lib/cloud.ts', {
    './supabase': { supabase: { auth: { getSession: async () => ({ data: { session: { access_token: 'test' } } }) } } },
    './sessionPending': load('../lib/sessionPending.ts'),
    'expo/fetch': { fetch: (_, options) => {
      assert.equal(options.signal, controller.signal);
      requests++;
      return new Promise((resolve) => { respond = resolve; });
    } },
  }, {
    process: { env: { EXPO_PUBLIC_SUPABASE_URL: 'https://db.test', EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'key' } },
    localStorage: { getItem: () => null, setItem: (...values) => writes.push(values) },
  });
  const answer = askSavedQuestion('removed', 'question', {}, () => {}, controller.signal);
  const rejected = assert.rejects(answer, /حُذفت الجلسة/);
  await new Promise(setImmediate);
  controller.abort();
  respond(Response.json({ nextOffset: 32 }));
  await rejected;
  assert.deepEqual(writes, []);
  assert.equal(requests, 1);
});
