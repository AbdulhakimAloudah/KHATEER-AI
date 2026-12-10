
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { PostgrestClient } from '@supabase/postgrest-js';
import ts from 'typescript';

const primary = { id: 'a', owner_id: 'owner' };
const secondary = { id: 'b', owner_id: 'owner' };
const foreign = { id: 'c', owner_id: 'another-owner' };

function fixture() {
  const rows = new Map([primary, secondary, foreign].map((row) => [row.id, row]));
  const local = new Map();
  const calls = [];
  let owner = 'owner';
  let failure;
  const client = new PostgrestClient('https://database.test', { fetch: async (input, options) => {
    const url = new URL(input);
    assert.equal(url.pathname, '/khateer_sessions');
    assert.equal(url.searchParams.get('owner_id'), 'eq.' + owner);
    const id = url.searchParams.get('id');
    const allowed = id?.startsWith('in.(') ? id.slice(4, -1).split(',') : id ? [id.slice(3)] : null;
    const matching = [...rows.values()].filter((row) => row.owner_id === owner && (!allowed || allowed.includes(row.id)));
    calls.push({ method: options.method, id });
    if (options.method === 'DELETE') {
      assert.match(new Headers(options.headers).get('Prefer'), /count=exact/);
      if (failure !== 'offline') for (const row of matching) rows.delete(row.id);
      if (failure) throw new Error('connection interrupted');
      return new Response(null, { status: 204, headers: { 'Content-Range': '*/' + matching.length } });
    }
    return Response.json(matching.map(({ id }) => ({ id })));
  } });
  client.auth = { getSession: async () => ({ data: { session: owner ? { user: { id: owner } } : null } }) };
  const localStorage = {
    get length() { return local.size; },
    key: (index) => [...local.keys()][index] ?? null,
    getItem: (key) => local.get(key) ?? null,
    setItem: (key, value) => local.set(key, value),
    removeItem: (key) => local.delete(key),
  };
  const load = (path, modules = {}) => {
    const exports = {};
    const source = readFileSync(new URL(path, import.meta.url), 'utf8');
    const code = ts.transpileModule(source, {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    }).outputText;
    vm.runInNewContext(code, { exports, localStorage, require: (name) => modules[name] });
    return exports;
  };
  const pending = load('../lib/sessionPending.ts');
  const repository = load('../lib/repository.ts', { './sessionPending': pending, './supabase': { supabase: client } });
  const putLocal = (id) => {
    local.set(pending.batchStorageKey(id), 'pending originals');
    pending.storePendingQuestions(id, [{ id: 'question' }]);
    local.set(pending.questionSearchKey(id, 'question'), '32');
  };
  local.set('khateer.conversation.font', 'largest');
  local.set('khateer.conversation.split', '0.65');
  local.set('khateer.speechEngine', 'phone');
  return { local, rows, calls, putLocal, pending, repository, fail: (mode) => { failure = mode; }, setOwner: (value) => { owner = value; } };
}

test('one owner-scoped DELETE confirms a session and cleans only its own pending keys', async () => {
  const f = fixture();
  for (const row of [primary, secondary, foreign]) f.putLocal(row.id);
  const result = await f.repository.deleteSavedSessions(primary, [primary, secondary]);
  assert.equal(result.count, 1);
  assert.equal(f.local.has(f.pending.batchStorageKey(primary.id)), true, 'remote confirmation precedes device cleanup');
  f.pending.clearDeletedSessions(result.owner, result.ids);
  assert.deepEqual(f.calls, [{ method: 'DELETE', id: 'eq.a' }]);
  assert.deepEqual([...f.rows.keys()], ['b', 'c']);
  assert.deepEqual([...f.pending.pendingSessionIds()], ['b', 'c']);
  assert.equal(f.local.get('khateer.conversation.font'), 'largest');
});

test('bulk deletes all current account sessions and finds older owned pending keys', async () => {
  const f = fixture();
  for (const row of [primary, secondary, foreign]) f.putLocal(row.id);
  const result = await f.repository.deleteSavedSessions('all', [primary, foreign]);
  f.pending.clearDeletedSessions(result.owner, result.ids);
  assert.equal(result.count, 2);
  assert.deepEqual(f.calls, [{ method: 'GET', id: 'in.(b,c)' }, { method: 'DELETE', id: null }]);
  assert.deepEqual([...f.rows.keys()], ['c']);
  assert.deepEqual([...f.pending.pendingSessionIds()], ['c']);
  assert.equal(f.local.get('khateer.conversation.split'), '0.65');
  assert.equal(f.local.get('khateer.speechEngine'), 'phone');
});

test('a foreign session or missing authentication refuses to send a delete', async () => {
  const f = fixture();
  await assert.rejects(f.repository.deleteSavedSessions(foreign, []), /لا تتبع/);
  f.setOwner(null);
  await assert.rejects(f.repository.deleteSavedSessions('all', []), /حسابك/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.rows.size, 3);
});

test('a failed request keeps all local work, and recovery checks absence without retrying deletion', async () => {
  const f = fixture();
  f.putLocal(primary.id);
  f.fail('offline');
  await assert.rejects(f.repository.deleteSavedSessions(primary, [primary]), /تحقق من الاتصال/);
  assert.equal(f.local.has(f.pending.batchStorageKey(primary.id)), true);
  assert.equal(f.rows.has(primary.id), true);
  assert.equal((await f.repository.confirmedMissingSessions('owner')).length, 0);
  f.fail('lost-receipt');
  await assert.rejects(f.repository.deleteSavedSessions(primary, [primary]), /تحقق من الاتصال/);
  assert.equal(f.local.has(f.pending.batchStorageKey(primary.id)), true);
  assert.equal(f.rows.has(primary.id), false);
  assert.deepEqual(Array.from(await f.repository.confirmedMissingSessions('owner')), ['a']);
  assert.deepEqual(f.calls.map(({ method }) => method), ['DELETE','GET','DELETE','GET']);
  f.pending.clearDeletedSessions('owner', ['a']);
  assert.equal(f.local.has(f.pending.batchStorageKey(primary.id)), false);
  assert.equal(f.pending.deletionJournal('owner').length, 0);
});

test('repeating a confirmed owner deletion after a lost response is idempotent', async () => {
  const f = fixture();
  f.rows.delete(primary.id);
  const result = await f.repository.deleteSavedSessions(primary, [primary]);
  assert.equal(result.count, 0);
  assert.deepEqual(Array.from(result.ids), ['a']);
});
