import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function load(path, modules = {}, globals = {}) {
  const exports = {};
  vm.runInNewContext(ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, { ...globals, exports, require: (name) => modules[name] });
  return exports;
}

const presentation = load('../lib/assistantPresentation.ts');
const { sessionHighlights } = presentation;
const { reviseUtterance, visibleUtterances, answerRowKey } = load('../lib/assistantRendering.ts');

test('speech corrections reuse the same row, and identical partials preserve its state', () => {
  let nextId = 0;
  const makeId = () => 'segment-' + ++nextId;
  const initial = reviseUtterance(null, '你好', makeId);
  const corrected = reviseUtterance(initial, '您好', makeId);
  assert.equal(corrected.id, initial.id);
  assert.equal(corrected.text, '您好');
  assert.equal(reviseUtterance(corrected, '您好', makeId), corrected);
  assert.equal(nextId, 1);
});

test('final text supplants its draft in place and receives each translation update', () => {
  const old = { id: 'legacy', batch_number: null, source_text: '你好', translation: 'مرحباً' };
  const draft = { id: 'new', text: '多' };
  const final = { id: draft.id, batch_number: 2, source_text: '多少钱？', translation: '' };
  const ids = (segments, partial) => Array.from(visibleUtterances(segments, partial), (row) => row.id);

  assert.deepEqual(ids([old], draft), ['legacy', 'new']);
  assert.equal(visibleUtterances([old], draft)[1].partial, true);
  assert.deepEqual(ids([old, final], draft), ['legacy', 'new']);
  assert.equal(visibleUtterances([old, final], draft)[1].partial, false);
  assert.equal(visibleUtterances([old, final], draft)[1].text, '多少钱？');
  assert.equal(visibleUtterances([old, { ...final, translation: 'كم' }], null)[1].translation, 'كم');
  assert.equal(visibleUtterances([old, { ...final, translation: 'كم السعر؟' }], null)[1].translation, 'كم السعر؟');
  assert.equal(final.batch_number, 2);
});

test('a streaming answer and its stored reply use the same question identity', () => {
  const pendingQuestionId = 'question-1';
  const reply = { id: 'saved-reply', assistant_meta: { reply_to: pendingQuestionId } };
  assert.equal(answerRowKey(pendingQuestionId), answerRowKey(reply.assistant_meta.reply_to));
  assert.notEqual(answerRowKey(pendingQuestionId), answerRowKey('question-2'));
});

test('key points show the latest fact and its source while accepting legacy summaries', () => {
  const first = { id: 'old', text: '20 يوان', replaced_by: 'new', source: { segment_id: 'a', batch_number: 1 } };
  const next = { id: 'new', text: '18 يوان', source: { segment_id: 'b', batch_number: 2 } };
  const current = sessionHighlights({ facts: [first, next], summary: 'ملخص الذاكرة' }, 'ملخص قديم');
  assert.equal(current.summary, 'ملخص الذاكرة');
  assert.equal(current.points.length, 1);
  assert.equal(current.points[0].source.segment_id, 'b');
  assert.equal(current.points[0].updated, true);
  assert.equal(sessionHighlights(undefined, 'ملخص قديم').summary, 'ملخص قديم');
});

test('an older source pauses only its panel, and returning resumes automatic following', () => {
  const frames = new Map();
  let next = 0;
  const states = [];
  const react = {
    useEffect() {},
    useState: (initial) => [initial, (value) => states.push(value)],
    useRef: (current) => ({ current }),
  };
  const { useFollowLatest } = load('../lib/useFollowLatest.ts', { react, './assistantPresentation': presentation }, {
    requestAnimationFrame: (fn) => { frames.set(++next, fn); return next; },
    cancelAnimationFrame: (id) => { frames.delete(id); },
  });
  const transcript = useFollowLatest();
  const chat = useFollowLatest();
  const calls = [];
  transcript.scrollProps.ref.current = {
    scrollTo: ({ y }) => calls.push('source-' + y), scrollToEnd: () => calls.push('transcript-end'),
  };
  chat.scrollProps.ref.current = { scrollToEnd: () => calls.push('chat-end') };
  const flush = () => { const scheduled = [...frames.values()]; frames.clear(); scheduled.forEach((fn) => fn()); };
  transcript.jumpTo(60);
  transcript.scrollProps.onContentSizeChange();
  chat.scrollProps.onContentSizeChange();
  flush();
  assert.deepEqual(calls, ['source-54', 'chat-end']);
  transcript.returnToLatest();
  flush();
  assert.equal(calls.at(-1), 'transcript-end');
  transcript.scrollProps.onScrollBeginDrag();
  transcript.scrollProps.onScroll({ nativeEvent: { contentOffset: { y: 20 }, layoutMeasurement: { height: 110 }, contentSize: { height: 850 } } });
  transcript.scrollProps.onContentSizeChange();
  flush();
  assert.equal(calls.length, 3);
  assert.equal(states.at(-1), false);
});
