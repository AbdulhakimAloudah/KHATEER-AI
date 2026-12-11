import assert from 'node:assert/strict';
import test from 'node:test';
import { createDictationAudio, dictationLimitMs, dictationSampleRate } from '../lib/dictationAudio.ts';

const input = (samples, makeSample, channels = 1) => {
  const view = new DataView(new ArrayBuffer(samples * channels * 2));
  for (let i = 0; i < samples * channels; i++) view.setInt16(i * 2, makeSample(i), true);
  return view.buffer;
};
const bytes = (frames) => Buffer.concat(frames.map((frame) => Buffer.from(frame, 'base64')));

function collect(onLevel = () => {}) {
  const frames = [];
  return { ...createDictationAudio(onLevel, (audio) => frames.push(audio)), frames };
}

test('mono PCM at 16 kHz reaches Qwen byte for byte, including the last partial frame', () => {
  const levels = [];
  const capture = collect((level) => levels.push(level));
  const audio = input(2054, (i) => i % 2 ? 2400 : -2400);
  capture.append(audio.slice(0, 302), 16000, 1);
  capture.append(audio.slice(302), 16000, 1);
  assert.equal(bytes(capture.frames).byteLength, 3200);
  assert.equal(capture.finish(), true);
  assert.deepEqual(bytes(capture.frames), Buffer.from(audio));
  assert.equal(levels.length, 2);
  assert.ok(levels.every((level) => level > 0));
});

test('fallback sample rates preserve phase and duration across native buffer boundaries', () => {
  const data = input(44100, (i) => Math.round(2500 * Math.sin(i / 90)));
  const single = collect();
  single.append(data, 44100, 1);
  const split = collect();
  for (let offset = 0; offset < data.byteLength; offset += 2934) split.append(data.slice(offset, offset + 2934), 44100, 1);
  single.finish(); split.finish();
  assert.equal(bytes(single.frames).byteLength, 32000);
  assert.deepEqual(bytes(split.frames), bytes(single.frames));
});

test('silent PCM is distinguishable and real levels drive the waveform', () => {
  const levels = [];
  const silent = collect((level) => levels.push(level));
  silent.append(input(16000, () => 0), 16000, 1);
  assert.equal(silent.finish(), false);
  const quiet = collect((level) => levels.push(level));
  quiet.append(input(1600, () => 250), 16000, 1);
  quiet.append(input(1600, () => 2600), 16000, 1);
  assert.equal(levels[0], 0);
  assert.ok(levels[1] > 0 && levels[2] > levels[1]);
  assert.equal(bytes(quiet.frames).byteLength, 6400);
});

test('capture has an exact upper duration bound and never drops short recorded samples', () => {
  const limit = dictationLimitMs / 1000 * dictationSampleRate;
  const capture = collect();
  capture.append(input(limit + 500, () => 190), 16000, 1);
  capture.finish();
  assert.equal(bytes(capture.frames).byteLength, limit * 2);
});
