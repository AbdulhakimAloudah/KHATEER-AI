import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function fixture() {
  const saved = new Map();
  const outbox = new Map();
  const timers = new Map();
  const analyzed = [];
  const errors = [];
  const memories = [];
  let nextTimer = 0;
  let clock = 0;
  let network = true;
  const storage = {
    getItem: (key) => outbox.get(key) ?? null,
    setItem: (key, value) => outbox.set(key, value),
    removeItem: (key) => outbox.delete(key),
  };
  const repo = {
    async addSegment(_, segment) {
      if (!network) throw Error('offline');
      if (!saved.has(segment.id)) saved.set(segment.id, { ...segment });
    },
    async updateSegment(_, id, changes) { Object.assign(saved.get(id), changes); },
    async sealBatch(_, ids) {
      assert.ok(ids.every((id) => saved.has(id)), 'Originals must be saved before sealing');
      const rows = ids.map((id) => saved.get(id));
      const number = rows[0].batch_number ?? Math.max(0, ...Array.from(saved.values(), (row) => row.batch_number ?? 0)) + 1;
      for (const row of rows) row.batch_number = number;
      return number;
    },
  };
  const cloud = {
    async analyzeSavedBatch(_, number) {
      analyzed.push(number);
      return { memory: { batches: {} } };
    },
  };
  const sandbox = {
    Error,
    AbortController,
    localStorage: storage,
    setTimeout(callback, inMs) { timers.set(++nextTimer, { callback, at: clock + inMs }); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  };
  function load(path, modules = {}) {
    const exports = {};
    const code = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, { ...sandbox, exports, require: (name) => modules[name] });
    return exports;
  }
  const types = load('../lib/assistantTypes.ts');
  const module = load('../lib/assistantBatches.ts', {
    './assistantTypes': types, './repository': repo, './cloud': cloud, './sessionPending': load('../lib/sessionPending.ts'),
  });
  const assistant = { id: 'business' };
  const create = () => module.createAssistantBatches({
    onNumber: () => {}, onMemory: (id) => memories.push(id), onError: (_, error) => errors.push(error),
  });
  async function advance(ms) {
    const until = clock + ms;
    while (true) {
      const due = [...timers].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      clock = due[1].at;
      timers.delete(due[0]);
      due[1].callback();
      await new Promise(setImmediate);
    }
    clock = until;
    await new Promise(setImmediate);
  }
  return {
    create, saved, analyzed, errors, memories, advance, types, assistant, outbox, repo, cloud,
    setNetwork: (active) => { network = active; },
    capture: (batcher, id) => batcher.capture('session', { id, source_text: id, translation: '', explanation: '', created_at: 'date' }, assistant),
  };
}

test('idle, count, and recording flush seal sequential batches', async () => {
  const f = fixture();
  const coordinator = f.create();
  f.capture(coordinator, 'a');
  await f.advance(f.types.BATCH_RULES.idleMs - 1);
  assert.deepEqual(f.analyzed, []);
  await f.advance(1);
  for (const id of ['b', 'c', 'd', 'e']) f.capture(coordinator, id);
  await f.advance(0);
  f.capture(coordinator, 'f');
  coordinator.flush('session', f.assistant);
  await f.advance(0);
  assert.deepEqual(f.analyzed, [1, 2, 3]);
  assert.deepEqual([...f.saved.values()].map((segment) => segment.batch_number), [1, 2, 2, 2, 2, 3]);
});

test('local drafts survive an offline failure and are recovered without duplicates', async () => {
  const f = fixture();
  const coordinator = f.create();
  f.setNetwork(false);
  f.capture(coordinator, 'a');
  coordinator.flush('session', f.assistant);
  await f.advance(0);
  assert.deepEqual(f.errors, ['offline']);
  assert.equal(f.saved.size, 0);
  const reopened = f.create();
  assert.equal(reopened.localSegments('session').length, 1);
  f.setNetwork(true);
  reopened.resume({ id: 'session' }, [], f.assistant);
  await f.advance(0);
  reopened.retry('session', f.assistant);
  await f.advance(0);
  assert.deepEqual(f.analyzed, [1]);
  assert.equal(f.saved.size, 1);
  assert.equal(reopened.localSegments('session').length, 0);
});

test('the maximum wait seals a draft even while final phrases keep arriving', async () => {
  const f = fixture();
  const coordinator = f.create();
  f.capture(coordinator, 'a');
  await f.advance(1700);
  f.capture(coordinator, 'b');
  await f.advance(1700);
  f.capture(coordinator, 'c');
  await f.advance(1599);
  assert.deepEqual(f.analyzed, []);
  await f.advance(1);
  assert.deepEqual(f.analyzed, [1]);
  assert.equal(f.saved.size, 3);
});

test('a confirmed deletion aborts analysis and drops late results while other sessions still sync', async () => {
  const f = fixture();
  let unblock;
  let analysisSignal;
  const analyze = f.cloud.analyzeSavedBatch;
  f.cloud.analyzeSavedBatch = (id, number, profile, signal) => {
    if (id !== 'session') return analyze(id, number, profile, signal);
    analysisSignal = signal;
    return new Promise((resolve) => { unblock = resolve; });
  };
  const worker = f.create();
  f.capture(worker, 'old');
  worker.flush('session', f.assistant);
  await f.advance(0);
  assert.equal(analysisSignal.aborted, false);
  worker.discard('session');
  f.outbox.delete('khateer.assistant.pending.session');
  unblock({ memory: { batches: {} } });
  await f.advance(0);
  assert.equal(analysisSignal.aborted, true);
  assert.deepEqual(f.memories, []);
  assert.deepEqual(f.errors, []);
  await worker.translated('session', { id: 'old', translation: 'late' });
  worker.retry('session', f.assistant);
  worker.resume({ id: 'session' }, [], f.assistant);
  assert.equal(f.outbox.has('khateer.assistant.pending.session'), false);
  worker.capture('other', { id:'kept', source_text:'valid', translation:'', explanation:'', created_at:'date' }, f.assistant);
  worker.flush('other', f.assistant);
  await f.advance(0);
  assert.deepEqual(f.memories, ['other']);
});

test('late original saves cannot seal a batch after the parent session is deleted', async () => {
  const f = fixture();
  const worker = f.create();
  let finish;
  let seals = 0;
  f.repo.addSegment = () => new Promise((resolve) => { finish = resolve; });
  f.repo.sealBatch = () => { seals++; };
  f.capture(worker, 'old');
  worker.flush('session', f.assistant);
  await f.advance(0);
  worker.discard('session');
  f.outbox.delete('khateer.assistant.pending.session');
  finish();
  await f.advance(0);
  assert.equal(seals, 0);
  assert.equal(f.outbox.has('khateer.assistant.pending.session'), false);
});
