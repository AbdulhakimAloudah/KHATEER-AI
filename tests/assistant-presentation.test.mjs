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
const { reviseUtterance, visibleUtterances, answerRowKey, isRepeatedFinal, sameTranscriptStructure } = load('../lib/assistantRendering.ts');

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

test('a duplicate final callback is ignored while a fresh utterance may repeat the same phrase', () => {
  assert.equal(isRepeatedFinal('مرحباً', 'مرحباً', null), true);
  assert.equal(isRepeatedFinal('مرحباً', 'مرحباً', { id: 'new-utterance', text: 'مر' }), false);
  assert.equal(isRepeatedFinal('مرحباً', 'كيف حالك؟', null), false);
});

test('translation chunks preserve source structure while insertions, ordering and batch assignment change it', () => {
  const first = { id: 'old', batch_number: null, created_at: '1', translation: '' };
  const second = { id: 'new', batch_number: 4, created_at: '2', translation: 'أهلاً' };
  assert.equal(sameTranscriptStructure([first, second], [{ ...first, translation: 'مرحباً' }, second]), true);
  assert.equal(sameTranscriptStructure([first, second], [{ ...first, batch_number: 3 }, second]), false);
  assert.equal(sameTranscriptStructure([first, second], [second, first]), false);
  assert.equal(sameTranscriptStructure([first], [first, second]), false);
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

function scrollHarness() {
  const frames = new Map();
  const states = new Map();
  let next = 0;
  let active;
  const react = {
    useCallback: (fn) => fn,
    useEffect() {},
    useState: (initial) => {
      const panel = active;
      states.set(panel, initial);
      return [initial, (value) => states.set(panel, value)];
    },
    useRef: (current) => ({ current }),
  };
  const { useFollowLatest } = load('../lib/useFollowLatest.ts', { react, './assistantPresentation': presentation }, {
    requestAnimationFrame: (fn) => { frames.set(++next, fn); return next; },
    cancelAnimationFrame: (id) => { frames.delete(id); },
  });
  const calls = [];
  function panel(name) {
    active = name;
    const result = useFollowLatest();
    result.scrollProps.ref.current = {
      scrollTo: ({ y }) => calls.push([name, y]),
      scrollToEnd: () => calls.push([name, 'latest']),
    };
    result.scrollProps.onLayout({ nativeEvent: { layout: { height: 200 } } });
    result.scrollProps.onContentSizeChange(400, 1000);
    return result;
  }
  const flush = () => {
    const scheduled = [...frames.values()];
    frames.clear();
    scheduled.forEach((fn) => fn());
  };
  const event = (y, height = 200, content = 1000) => ({
    nativeEvent: { contentOffset: { y }, layoutMeasurement: { height }, contentSize: { height: content } },
  });
  return { calls, event, flush, panel, states };
}

test('a source pauses only its pane and return to latest resumes following', () => {
  const { calls, flush, panel, states } = scrollHarness();
  const transcript = panel('transcript');
  const chat = panel('chat');
  flush();
  calls.length = 0;
  transcript.jumpTo(60);
  transcript.scrollProps.onContentSizeChange(400, 1200);
  chat.scrollProps.onContentSizeChange(400, 1200);
  flush();
  assert.deepEqual(calls, [['transcript', 54], ['chat', 'latest']]);
  assert.equal(states.get('transcript'), false);
  transcript.returnToLatest();
  flush();
  assert.deepEqual(calls.at(-1), ['transcript', 'latest']);
  assert.equal(states.get('transcript'), true);
});

test('layout and programmatic offsets cannot re-enable following while reading', () => {
  const { calls, event, flush, panel, states } = scrollHarness();
  const transcript = panel('transcript');
  flush();
  calls.length = 0;
  const props = transcript.scrollProps;
  props.onScrollBeginDrag();
  props.onScroll(event(310));
  props.onScrollEndDrag(event(310));
  props.onLayout({ nativeEvent: { layout: { height: 690 } } });
  props.onScroll(event(310, 690));
  assert.equal(states.get('transcript'), true);
  props.onContentSizeChange(400, 1200);
  flush();
  assert.equal(states.get('transcript'), false);
  assert.deepEqual(calls, []);
});

test('a user fling back to newest restores auto-follow, and a visible source needs no arrow', () => {
  const { calls, event, flush, panel, states } = scrollHarness();
  const transcript = panel('transcript');
  flush();
  calls.length = 0;
  const props = transcript.scrollProps;
  props.onScrollBeginDrag();
  props.onScrollEndDrag(event(500));
  props.onMomentumScrollBegin();
  props.onMomentumScrollEnd(event(775));
  props.onContentSizeChange(400, 1200);
  flush();
  assert.deepEqual(calls, [['transcript', 'latest']]);
  transcript.jumpTo(1100);
  assert.equal(states.get('transcript'), true);
  assert.deepEqual(calls.at(-1), ['transcript', 1000]);
});

test('conversation preferences round-trip locally and keep both panes usable', () => {
  const saved = new Map();
  const prefs = load('../lib/assistantPreferences.ts', {}, {
    localStorage: { getItem: (key) => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value) },
  });
  assert.equal(prefs.readConversationSplit(), 0.5);
  assert.equal(prefs.readConversationFont(), 'medium');
  prefs.saveConversationSplit(0.7);
  prefs.saveConversationFont('largest');
  assert.equal(prefs.readConversationSplit(), 0.7);
  assert.equal(prefs.readConversationFont(), 'largest');
  assert.equal(prefs.conversationFontOffset('largest'), 4);
  prefs.saveConversationSplit(1);
  assert.equal(prefs.readConversationSplit(), 0.8);
  assert.equal(prefs.transcriptHeight(600, 0.2), 120);
  assert.equal(prefs.transcriptHeight(180, 0.2), 104);
  assert.equal(prefs.transcriptHeight(180, 0.8), 124);
  const shortSplit = prefs.transcriptHeight(90, 0.2);
  assert.ok(shortSplit >= 60 && shortSplit < 90);
  assert.equal(prefs.transcriptHeight(105, 0.2), 80);
  assert.equal(prefs.transcriptHeight(60, 0.2), 60);
  assert.equal(prefs.transcriptHeight(40, 0.2), 40);
});
