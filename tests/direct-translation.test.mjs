import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';
import { restoreDirectTurn, serializeDirectTurn, directAssistantId } from '../lib/directTranslation.ts';

const source = readFileSync(new URL('../lib/directPersistence.ts', import.meta.url), 'utf8');
const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
const session = { id: 'fixture', owner_id: 'owner', assistant_id: directAssistantId, source_language: 'ar-SA', target_language: 'zh-CN' };
const turn = { id: 'turn', source: 'zh-CN', target: 'ar-SA', text: '你好', translation: 'أهلاً', createdAt: '2026-12-13T02:00:00Z' };

test('restores each direction independently of the original conversation direction', () => {
  const segment = serializeDirectTurn(turn);
  assert.deepEqual(restoreDirectTurn(segment, { source: 'ar-SA', target: 'zh-CN' }), { ...turn, failed: false });
  assert.equal(restoreDirectTurn({ ...segment, translation: '' }, turn).failed, true);
  const automatic = serializeDirectTurn({ ...turn, sourceAutomatic: true });
  assert.equal(restoreDirectTurn(automatic, turn).sourceAutomatic, true);
});

function fixture() {
  const exports = {};
  const store = new Map();
  const calls = [];
  let owner = 'owner';
  let deleted = false;
  let fail = true;
  vm.runInNewContext(code, {
    exports, localStorage: { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value), removeItem: (key) => store.delete(key) },
    require: (id) => ({
      './cloud': { ensureSupabaseSession: async () => ({ user: { id: owner } }) },
      './sessionPending': { directPendingKey: (id) => id, deletionJournal: () => deleted ? ['fixture'] : [] },
      './repository': {
        createSession: async (_, id) => calls.push(['create', id]),
        addMessage: async () => {},
        addSegment: async (_, segment) => { if (fail) throw Error('offline'); calls.push(['segment', segment.id]); },
        updateSegment: async () => calls.push(['translation']),
      },
    })[id],
  });
  return { ...exports, calls, online: () => { fail = false; }, wrongOwner: () => { owner = 'other'; }, deletePending: () => { deleted = true; } };
}

test('retry retains the finalized text, updates translation once, and does not recreate the parent', async () => {
  const f = fixture();
  f.stageDirect(session, true, [serializeDirectTurn({ ...turn, translation: '' })], []);
  await assert.rejects(f.syncDirect(session.id), /offline/);
  assert.equal(f.readDirectPending(session.id).create, false);
  f.stageDirect(session, true, [serializeDirectTurn(turn)], []);
  f.online();
  await Promise.all([f.syncDirect(session.id), f.syncDirect(session.id)]);
  assert.deepEqual(f.calls, [['create', 'fixture'], ['segment', 'turn'], ['translation']]);
  assert.equal(f.readDirectPending(session.id), null);
});

test('synchronization ignores a different owner and an in-flight deletion', async () => {
  const denied = fixture();
  denied.stageDirect(session, true, [serializeDirectTurn(turn)], []);
  denied.wrongOwner();
  await denied.syncDirect(session.id);
  assert.deepEqual(denied.calls, []);
  const deleting = fixture();
  deleting.stageDirect(session, true, [serializeDirectTurn(turn)], []);
  deleting.deletePending();
  await deleting.syncDirect(session.id);
  assert.deepEqual(deleting.calls, []);
});
