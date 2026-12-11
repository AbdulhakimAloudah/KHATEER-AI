import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import ts from 'typescript';

const path = new URL('../App.tsx', import.meta.url);
const ast = ts.createSourceFile('App.tsx', readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
const app = ast.statements.find((node) => node.name?.text === 'App');
const functions = app.body.statements.filter((node) =>
  ['releaseDictation', 'cancelDictation', 'confirmDictation'].includes(node.name?.text));
const runtime = ts.transpileModule(
  functions.map((node) => node.getText(ast)).join('\n'),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
).outputText;

function fixture(engine, waiting) {
  const calls = [];
  const context = vm.createContext({
    dictation: { current: { engine, waiting } }, resumeToken: { current: null },
    activeEngine: { current: engine === 'phone' ? null : engine }, dictateRequest: { current: null },
    retryDictation: { current: null }, recordedDictation: { current: null }, sessionRef: { current: { source_language: 'zh-CN' } },
    languageForDictation: { current: 'ar' },
    qwen: { finishDictation: () => { calls.push('release'); return ['pcm']; } },
    startListening: () => calls.push('restart-native'),
    submitDictation: (frames) => calls.push(frames[0]),
    setDictationState: () => {}, setDictationError: () => {}, clearTimeout,
  });
  vm.runInContext(runtime, context);
  return { context, calls };
}

test('both Qwen engines release the shared audio route before transcribing', () => {
  for (const engine of ['qwen', 'qwen-live']) {
    const { context, calls } = fixture(engine);
    context.confirmDictation();
    assert.deepEqual(calls, ['release', 'pcm']);
  }
});

test('phone restarts before sending audio and cancellation sends no request', () => {
  const confirmed = fixture('phone');
  confirmed.context.confirmDictation();
  assert.deepEqual(confirmed.calls, ['release', 'restart-native', 'pcm']);
  const canceled = fixture('phone');
  canceled.context.cancelDictation();
  assert.deepEqual(canceled.calls, ['release', 'restart-native']);
});

test('no engine starts when dictation began while translation was off', () => {
  const { context, calls } = fixture(null);
  context.confirmDictation();
  assert.deepEqual(calls, ['release', 'pcm']);
});

test('leaving while the phone engine stops invalidates the pending restart', async () => {
  let stopped;
  const { context, calls } = fixture('phone', new Promise((resolve) => { stopped = resolve; }));
  context.cancelDictation();
  context.cancelDictation(false);
  stopped(true);
  await Promise.resolve();
  assert.deepEqual(calls, ['release']);
});
