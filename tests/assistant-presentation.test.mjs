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
const { transcriptGroups, batchShade, sessionHighlights, sourceOffset } = presentation;

test('transcript groups retain real batch numbers and keep every source/translation pair intact', () => {
  const row = (id, number) => ({ id, batch_number: number, source_text: 'source-' + id, translation: 'translation-' + id });
  const groups = transcriptGroups([row('old', null), row('a', 1), row('b', 1), row('c', 2), row('d', 3)]);
  assert.deepEqual(Array.from(groups, (group) => group.number), [null, 1, 2, 3]);
  assert.equal(groups[1].segments[1].source_text, 'source-b');
  assert.equal(groups[1].segments[1].translation, 'translation-b');
  assert.equal(batchShade(1), batchShade(3));
  assert.notEqual(batchShade(1), batchShade(2));
});

test('source position is calculated by exact segment ID even within the same batch', () => {
  const groups = new Map([['batch-2', 160]]);
  const positions = new Map([['a', { group: 'batch-2', y: 10 }], ['b', { group: 'batch-2', y: 55 }]]);
  assert.equal(sourceOffset('b', groups, positions), 215);
  assert.equal(sourceOffset('a', groups, positions), 170);
  assert.equal(sourceOffset('unknown', groups, positions), undefined);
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
