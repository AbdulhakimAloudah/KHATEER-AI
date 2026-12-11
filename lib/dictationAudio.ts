export const dictationSampleRate = 16000;
export const dictationLimitMs = 25000;
const frameSamples = dictationSampleRate / 10;
const maxSamples = dictationSampleRate * dictationLimitMs / 1000;
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function encodePcmBase64(bytes: Uint8Array) {
  let encoded = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = bytes[i + 1] ?? 0, c = bytes[i + 2] ?? 0;
    encoded += alphabet[a >>> 2] + alphabet[((a & 3) << 4) | (b >>> 4)]
      + (i + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >>> 6)] : '=')
      + (i + 2 < bytes.length ? alphabet[c & 63] : '=');
  }
  return encoded;
}

export function createDictationAudio(onLevel: (level: number) => void) {
  const frames: string[] = [];
  const pcm = new DataView(new ArrayBuffer(frameSamples * 2));
  let frameLength = 0;
  let samples = 0;
  let peak = 0;
  let phase = 0;
  let sum = 0;
  let inputSamples = 0;
  let inputRate = 0;

  function flushFrame() {
    if (frameLength) frames.push(encodePcmBase64(new Uint8Array(pcm.buffer, 0, frameLength * 2)));
    frameLength = 0;
  }

  function append(data: ArrayBuffer, rate: number, channels: number) {
    if (!Number.isFinite(rate) || rate < 8000 || (channels !== 1 && channels !== 2) || samples >= maxSamples) return;
    if (rate !== inputRate) {
      inputRate = rate;
      phase = sum = inputSamples = 0;
    }
    const source = new DataView(data);
    let squareSum = 0, measured = 0;
    for (let offset = 0; offset + channels * 2 <= source.byteLength && samples < maxSamples; offset += channels * 2) {
      const left = source.getInt16(offset, true);
      const input = channels === 1 ? left : (left + source.getInt16(offset + 2, true)) / 2;
      sum += input;
      inputSamples++;
      phase += dictationSampleRate;
      if (phase < rate) continue;
      const value = Math.round(sum / inputSamples);
      sum = inputSamples = 0;
      peak = Math.max(peak, Math.abs(value));
      while (phase >= rate && samples < maxSamples) {
        phase -= rate;
        pcm.setInt16(frameLength++ * 2, value, true);
        samples++;
        squareSum += value * value;
        measured++;
        if (frameLength === frameSamples) flushFrame();
      }
    }
    if (measured) onLevel(Math.min(1, Math.sqrt(squareSum / measured) / 6000));
  }

  return {
    append,
    finish() {
      flushFrame();
      return peak > 12 ? frames : [];
    },
  };
}
