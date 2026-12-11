import assert from 'node:assert/strict';
import test from 'node:test';
import { paragraphStarts } from '../lib/transcriptParagraphs.ts';
import { chinesePronunciation, revealSteps } from '../lib/transcriptText.ts';
import { readPinyin, savePinyin, transcriptHeight } from '../lib/assistantPreferences.ts';

const row = (id, start, end = start, extras = {}) => ({ id, text: 'مرحبا.', start, end, partial: false, ...extras });
const starts = (rows) => [...paragraphStarts(rows)];

test('starts a new display paragraph after five sentences without changing row IDs', () => {
  const rows = Array.from({ length: 6 }, (_, n) => row(String(n), n * 301));
  assert.deepEqual(starts(rows), ['0', '5']);
  assert.deepEqual(starts(rows.map((part) => ({ ...part, translation: part.id === '0' ? 'late translation' : '' }))), ['0', '5']);
});

test('two seconds of speech silence, a new speaker, and an elapsed 30 seconds are independent triggers', () => {
  assert.deepEqual(starts([row('a', 0, 620), row('b', 2619), row('c', 4619)]), ['a', 'c']);
  assert.deepEqual(starts([row('a', 0, 100, { speaker: 1 }), row('b', 101, 200, { speaker: 2 })]), ['a', 'b']);
  assert.deepEqual(starts([row('a', 0, 29999), row('b', 30000)]), ['a', 'b']);
});

test('blank or translation-only partials do not create empty paragraphs', () => {
  assert.deepEqual(starts([row('a', 0), row('empty', 4000, 4000, { text: '', partial: true })]), ['a']);
});

test('local Pinyin respects common contextual readings and skips other scripts', () => {
  assert.equal(chinesePronunciation('银行行长'), 'yín háng háng zhǎng');
  assert.equal(chinesePronunciation('我去重庆。'), 'wǒ qù chóng qìng');
  assert.equal(chinesePronunciation('مرحبا hello'), '');
  const text = 'العربية 中国 and English';
  assert.equal(revealSteps(text).join(''), text);
});

test('Pinyin defaults off and the centered splitter reserves room for both panes', () => {
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) };
  assert.equal(readPinyin(), false);
  savePinyin(true);
  assert.equal(readPinyin(), true);
  assert.equal(transcriptHeight(400, 0.8, true), 300);
  assert.ok(transcriptHeight(80, 0.8, true) < 50);
});
