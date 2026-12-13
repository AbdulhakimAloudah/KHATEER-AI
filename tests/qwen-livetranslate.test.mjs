import assert from 'node:assert/strict';
import test from 'node:test';
import { createLiveTranslation, withSpeaker } from '../lib/qwenLiveTranslation.ts';
import { liveTranslationWav } from '../lib/liveTranslationWav.ts';

const source = 'conversation.item.input_audio_transcription.';
const link = (id, original) => ({
  type: 'conversation.item.created', previous_item_id: original, item: { id, role: 'assistant' },
});

function fixture(finalSourceOnlyOnFlush = false, onAudio) {
  const updates = [];
  const speakers = new Map();
  let sequence = 0;
  const stream = createLiveTranslation((turn, final) => updates.push({ ...turn, final }), (id) => {
    if (!speakers.has(id)) speakers.set(id, speakers.size + 1);
    return speakers.get(id);
  }, () => String(++sequence), finalSourceOnlyOnFlush, onAudio);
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

test('streams audio transcripts and associates completed PCM with the saved turn once', () => {
  const clips = [];
  const { handle, updates } = fixture(true, (id, chunks) => clips.push({ id, chunks }));
  const pcm = { type: 'response.audio.delta', response_id: 'response', item_id: 'translation' };
  handle({ ...pcm, delta: 'AQ==', event_id: 'pcm1' });
  handle({ ...pcm, delta: 'AQ==', event_id: 'pcm1' });
  handle(link('translation', 'original'));
  handle({ type: source + 'completed', item_id: 'original', transcript: '你好' });
  handle({ type: 'response.audio_transcript.delta', item_id: 'translation', delta: 'مر' });
  handle({ type: 'response.audio_transcript.done', item_id: 'translation', transcript: 'مرحبًا' });
  assert.equal(updates.at(-2).translation, 'مر');
  assert.equal(updates.at(-1).translation, 'مرحبًا');
  assert.equal(updates.at(-1).final, true);
  handle({ ...pcm, delta: 'AgME', event_id: 'pcm2' });
  handle({ type: 'response.audio.done', response_id: 'response', item_id: 'translation' });
  assert.deepEqual(clips, []);
  const done = { type: 'response.done', response: { id: 'response', status: 'completed' } };
  handle(done);
  handle(done);
  assert.deepEqual(clips, [{ id: updates.at(-1).id, chunks: ['AQ==', 'AgME'] }]);
  const wav = Buffer.from(liveTranslationWav(clips[0].chunks));
  assert.equal(wav.toString('ascii', 0, 4), 'RIFF');
  assert.equal(wav.readUInt32LE(24), 24000);
  assert.equal(wav.readUInt16LE(34), 16);
  assert.equal(wav.readUInt32LE(40), 4);
  assert.deepEqual([...wav.subarray(44)], [1, 2, 3, 4]);
});

test('incomplete or interrupted audio is not queued for playback', () => {
  const clips = [];
  const { handle, flush } = fixture(true, (...args) => clips.push(args));
  handle(link('translation', 'original'));
  handle({ type: source + 'completed', item_id: 'original', transcript: '你好' });
  handle({ type: 'response.audio.delta', response_id: 'response', item_id: 'translation', delta: 'AQI=' });
  handle({ type: 'response.done', response: { id: 'response', status: 'incomplete' } });
  handle({ type: 'response.audio.delta', response_id: 'second', item_id: 'translation', delta: 'AwQ=' });
  flush();
  handle({ type: 'response.done', response: { id: 'second', status: 'completed' } });
  assert.deepEqual(clips, []);
});

test('a finished audio response waits for the matching final transcript', () => {
  const clips = [];
  const { handle, updates } = fixture(true, (id) => clips.push(id));
  handle(link('translation', 'original'));
  handle({ type: 'response.audio.delta', response_id: 'response', item_id: 'translation', delta: 'AQI=' });
  handle({ type: 'response.audio_transcript.done', item_id: 'translation', transcript: 'مرحبًا' });
  handle({ type: 'response.done', response: { id: 'response', status: 'completed' } });
  assert.deepEqual(clips, []);
  handle({ type: source + 'completed', item_id: 'original', transcript: '你好' });
  assert.deepEqual(clips, [updates.at(-1).id]);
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
