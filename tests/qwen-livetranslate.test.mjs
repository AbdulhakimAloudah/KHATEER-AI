import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveTranslation, withSpeaker } from '../lib/qwenLiveTranslation.ts';

const source = 'conversation.item.input_audio_transcription.';
const link = (id, original) => ({
  type: 'conversation.item.created', previous_item_id: original, item: { id, role: 'assistant' },
});

function fixture(finalSourceOnlyOnFlush = false) {
  const updates = [];
  const speakers = new Map();
  let sequence = 0;
  const stream = createLiveTranslation((turn, final) => updates.push({ ...turn, final }), (id) => {
    if (!speakers.has(id)) speakers.set(id, speakers.size + 1);
    return speakers.get(id);
  }, () => String(++sequence), finalSourceOnlyOnFlush);
  return { ...stream, updates };
}

test('streams source and linked translation, preserving row identity and provider speaker', () => {
  const { handle, updates } = fixture();
  handle({ type: 'input_audio_buffer.speech_started', item_id: 'zh', speaker_id: 0 });
  handle({ type: source + 'delta', item_id: 'zh', delta: '你' });
  handle({ type: 'response.text.delta', item_id: 'ar', delta: 'مر', event_id: 'partial' });
  handle(link('ar', 'zh'));
  handle({ type: 'response.text.delta', item_id: 'ar', delta: 'مر', event_id: 'partial' });
  assert.deepEqual(updates.map(({ translation }) => translation), ['', 'مر']);
  handle({ type: 'response.text.done', item_id: 'ar', text: 'مرحبًا' });
  handle({ type: source + 'completed', item_id: 'zh', transcript: '你好' });
  handle({ type: source + 'completed', item_id: 'zh', transcript: '你好' });
  assert.equal(updates.filter(({ final }) => final).length, 1);
  assert.equal(new Set(updates.map(({ id }) => id)).size, 1);
  assert.equal(updates.at(-1).translation, 'مرحبًا');
  assert.equal(withSpeaker(updates.at(-1)), 'المتحدث 1: 你好');
});

test('direct translation keeps a final original without promoting an unfinished translation', () => {
  const { handle, flush, updates } = fixture(true);
  handle({ type: source + 'delta', item_id: 'partial-source', delta: 'غير مكتمل' });
  handle({ type: source + 'completed', item_id: 'final-source', transcript: 'مرحبا' });
  handle(link('zh', 'final-source'));
  handle({ type: 'response.text.delta', item_id: 'zh', delta: '你' });
  assert.equal(flush(), true);
  assert.deepEqual(updates.filter(({ final }) => final).map(({ text, translation }) => [text, translation]), [['مرحبا', '']]);
});

test('keeps interrupted speech and does not add a speaker without an identifier', () => {
  const { handle, flush, updates } = fixture();
  handle({ type: source + 'delta', item_id: 'ar', delta: 'مرحبا' });
  handle(link('zh', 'ar'));
  handle({ type: 'response.text.delta', item_id: 'zh', delta: '你' });
  assert.equal(flush(), true);
  assert.equal(flush(), false);
  assert.equal(updates.filter(({ final }) => final).length, 1);
  assert.equal(withSpeaker(updates.at(-1)), 'مرحبا');
  assert.equal(updates.at(-1).translation, '你');
});

test('a long sequence retains speaker mapping and repeated phrases are separate turns', () => {
  const { handle, updates } = fixture();
  for (let n = 0; n < 1000; n++) {
    const original = 's' + n;
    const translated = 't' + n;
    handle({ type: 'input_audio_buffer.speech_started', item_id: original, speaker_id: n % 2 });
    handle({ type: source + 'completed', item_id: original, transcript: 'مرحبا' });
    handle(link(translated, original));
    handle({ type: 'response.text.done', item_id: translated, text: '你好' });
  }
  const finals = updates.filter(({ final }) => final);
  assert.equal(finals.length, 1000);
  assert.equal(new Set(finals.map(({ id }) => id)).size, 1000);
  assert.equal(finals.at(-1).speaker, 2);
});
