import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { createQwenAudioQueue } from '../lib/qwenAudioQueue.ts';
import * as dictationAudio from '../lib/dictationAudio.ts';

const source = readFileSync(new URL('../lib/qwenSpeech.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const asr = { type: 'asr', language: 'ar-SA' };
const live = { type: 'translate', target: 'ar-SA', onUtterance() {}, newId: () => 'turn', speakerOffset: 0 };

function fixture({ preload = false, authenticate = async () => ({ access_token: 'test' }) } = {}) {
  const sockets = [];
  const timers = new Set();
  const callbacks = [];
  let nativeStarts = 0;
  let nativeStops = 0;
  let permissionChecks = 0;
  let changeAppState;
  let receiveBuffer;
  class Socket {
    static OPEN = 1;
    readyState = 1;
    events = [];
    constructor(url) { this.url = url; sockets.push(this); }
    send(payload) { this.events.push(JSON.parse(payload)); }
    close(code = 1000) {
      if (this.readyState !== Socket.OPEN) return;
      this.readyState = 3;
      this.onclose?.({ code });
    }
    emit(type, data = {}) { this.onmessage({ data: JSON.stringify({ type, ...data }) }); }
    audio() { return this.events.filter(({ type }) => type === 'input_audio_buffer.append').map(({ audio }) => audio); }
  }
  const modules = {
    'expo-audio': {
      getRecordingPermissionsAsync: async () => { permissionChecks++; return { granted: true }; },
      useAudioStream: ({ onBuffer }) => {
        receiveBuffer = onBuffer;
        return { stream: { start: async () => { nativeStarts++; }, stop: () => { nativeStops++; } } };
      },
    },
    react: { useEffect: (mount) => { if (preload) mount(); }, useRef: (current) => ({ current }) },
    'react-native': { AppState: { addEventListener: (_event, callback) => {
      changeAppState = callback;
      return { remove() {} };
    } } },
    './cloud': { ensureSupabaseSession: authenticate },
    './dictationAudio': dictationAudio,
    './qwenAudioQueue': { createQwenAudioQueue },
    './qwenLiveTranslation': { createLiveTranslation: () => ({ flush() {}, handle() {} }) },
  };
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, require: (id) => modules[id], WebSocket: Socket, process: { env: {} },
    setTimeout: (fn, ms) => { const timer = { fn, ms }; timers.add(timer); return timer; },
    clearTimeout: (timer) => timers.delete(timer),
  });
  const speech = exports.useQwenSpeech();
  return {
    sockets, timers, callbacks, speech,
    get nativeStarts() { return nativeStarts; },
    get nativeStops() { return nativeStops; },
    get permissionChecks() { return permissionChecks; },
    changeAppState: (next) => changeAppState?.(next),
    start: (mode) => speech.start(mode, {
      onStart: () => callbacks.push('recording'),
      onEnd: (error) => callbacks.push(error || 'ended'),
    }),
    buffer(sample) {
      const data = new Int16Array(1600).fill(sample);
      receiveBuffer({ data: data.buffer, sampleRate: 16000, channels: 1 });
      return Buffer.from(data.buffer).toString('base64');
    },
  };
}

for (const [name, mode] of [['ASR', asr], ['LiveTranslate', { ...live, onAudio() {} }]]) {
test(name + ' starts PCM before authentication with the preflight permission', async () => {
  let authorize;
  const auth = new Promise((resolve) => { authorize = resolve; });
  const f = fixture({ preload: true, authenticate: () => auth });
  await tick();
  const start = f.start(mode);
  assert.equal(f.nativeStarts, 1);
  await start;
  const first = f.buffer(150);
  assert.equal(f.permissionChecks, 1);
  assert.equal(f.sockets.length, 0);
  authorize({ access_token: 'test' });
  await tick();
  f.sockets[0].emit('session.updated');
  assert.deepEqual(f.sockets[0].audio(), [first]);
  f.changeAppState('background');
  f.changeAppState('active');
  await tick();
  assert.equal(f.permissionChecks, 2);
});
}

test('only direct playback requests audio output from the relay', async () => {
  for (const wantAudio of [false, true]) {
    const f = fixture();
    await f.start(wantAudio ? { ...live, onAudio() {} } : live);
    const [socket] = f.sockets;
    socket.emit('session.created');
    assert.equal(socket.events[0].type, 'khateer.configure');
    assert.equal(socket.events[0].audio_output, wantAudio ? true : undefined);
  }
});

for (const [name, mode] of [['ASR', asr], ['LiveTranslate', live]]) {
  test(name + ' starts capture before WebSocket readiness and preserves initial and live frames', async () => {
    const f = fixture();
    await Promise.all([f.start(mode), f.start(mode)]);
    assert.equal(f.nativeStarts, 1);
    assert.deepEqual(f.callbacks, ['recording']);
    const [socket] = f.sockets;
    assert.match(socket.url, mode.type === 'asr' ? /qwen-asr$/ : /qwen-livetranslate$/);
    const first = f.buffer(150);
    const second = f.buffer(250);
    assert.deepEqual(socket.audio(), []);
    socket.emit('session.updated');
    const third = f.buffer(350);
    assert.deepEqual(socket.audio(), [first, second, third]);
    f.speech.stop();
    assert.equal(socket.events.at(-1).type, 'session.finish');
    assert.equal(f.nativeStops, 1);
  });

  test(name + ' buffers through reconnect without replaying accepted frames', async () => {
    const f = fixture();
    await f.start(mode);
    const [original] = f.sockets;
    original.emit('session.updated');
    const sent = f.buffer(150);
    original.close(1006);
    const queued = f.buffer(250);
    const reconnect = [...f.timers].find(({ ms }) => ms === 800);
    reconnect.fn();
    await tick();
    const replacement = f.sockets[1];
    const later = f.buffer(350);
    replacement.emit('session.updated');
    assert.deepEqual(original.audio(), [sent]);
    assert.deepEqual(replacement.audio(), [queued, later]);
    assert.equal(f.nativeStarts, 1);
  });

  test(name + ' isolates dictation and resumes translation on the existing recorder', async () => {
    const f = fixture();
    await f.start(mode);
    const [socket] = f.sockets;
    socket.emit('session.updated');
    const translated = f.buffer(150);
    const dictated = [];
    await f.speech.startDictation(() => {}, (audio) => dictated.push(audio));
    const question = f.buffer(250);
    assert.equal(f.speech.finishDictation(), true);
    const resumed = f.buffer(350);
    assert.deepEqual(socket.audio(), [translated, resumed]);
    assert.deepEqual(dictated, [question]);
    assert.equal(f.nativeStarts, 1);
    assert.equal(f.nativeStops, 0);
  });
}

test('cancelling while connecting stops the recorder and discards buffered frames', async () => {
  const f = fixture();
  await f.start(live);
  f.buffer(150);
  f.speech.cancel(true);
  f.sockets[0].emit('session.updated');
  assert.equal(f.nativeStops, 1);
  assert.deepEqual(f.sockets[0].audio(), []);
});

test('a stalled connection stops at the queue bound without dropping the oldest frame', async () => {
  const f = fixture();
  await f.start(asr);
  for (let index = 0; index < 101; index++) f.buffer(150);
  assert.equal(f.nativeStops, 1);
  assert.match(f.callbacks.at(-1), /امتلأ/);
  assert.deepEqual(f.sockets[0].audio(), []);
});

test('drain retains the failed send and its successors at the head of the queue', () => {
  const queue = createQwenAudioQueue();
  for (const audio of ['first', 'second', 'third']) queue.append(audio);
  const sent = [];
  assert.throws(() => queue.drain((audio) => {
    if (audio === 'second') throw new Error('network');
    sent.push(audio);
  }));
  queue.drain((audio) => sent.push(audio));
  assert.deepEqual(sent, ['first', 'second', 'third']);
});
