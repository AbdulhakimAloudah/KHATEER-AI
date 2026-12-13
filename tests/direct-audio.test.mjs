import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';
import { liveTranslationWav } from '../lib/liveTranslationWav.ts';

const source = readFileSync(new URL('../lib/useDirectAudio.ts', import.meta.url), 'utf8');
const compiled = ts.transpileModule(source, { compilerOptions: {
  target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
} }).outputText;

test('plays queued translations after releasing the microphone and replays the cached clip', () => {
  const files = new Map();
  const events = [];
  let finish;
  let cleanup;
  const modules = {
    'expo-audio': {
      createAudioPlayer: (uri) => ({
        addListener: (_event, callback) => {
          finish = () => callback({ didJustFinish: true });
          return { remove() {} };
        },
        play: () => events.push(['play', uri]),
        release: () => events.push(['release', uri]),
      }),
    },
    'expo-file-system': {
      Paths: { cache: 'cache' },
      File: class {
        constructor(_directory, name) { this.uri = name; }
        get exists() { return files.has(this.uri); }
        create() { files.set(this.uri, null); }
        write(bytes) { files.set(this.uri, Buffer.from(bytes)); }
        delete() { files.delete(this.uri); }
      },
    },
    react: {
      useCallback: (callback) => callback,
      useEffect: (effect) => { cleanup = effect(); },
      useRef: (value) => ({ current: value }),
      useState: (value) => [value, () => {}],
    },
    'react-native': {
      AppState: { addEventListener: () => ({ remove() {} }) },
      Platform: { OS: 'android' },
    },
    './liveTranslationWav': { liveTranslationWav },
  };
  const exports = {};
  vm.runInNewContext(compiled, { exports, require: (id) => modules[id], setTimeout, clearTimeout });
  const audio = exports.useDirectAudio();
  audio.pauseForRecording();
  audio.add('first', ['AQI=']);
  audio.add('second', ['AwQ=']);
  audio.replay('first');
  assert.equal(files.size, 0);
  assert.deepEqual(events, []);
  audio.recordingEnded();
  assert.deepEqual(events, [['play', 'livetranslate-first.wav']]);
  assert.deepEqual([...files.get('livetranslate-first.wav').subarray(44)], [1, 2]);
  finish();
  assert.deepEqual(events.slice(-2), [['release', 'livetranslate-first.wav'], ['play', 'livetranslate-second.wav']]);
  finish();
  audio.replay('first');
  assert.deepEqual(events.at(-1), ['play', 'livetranslate-first.wav']);
  audio.pauseForRecording();
  assert.deepEqual(events.at(-1), ['release', 'livetranslate-first.wav']);
  cleanup();
  assert.equal(files.size, 0);
});
