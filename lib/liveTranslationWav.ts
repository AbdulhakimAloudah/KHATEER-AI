const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const digits = new Int16Array(128).fill(-1);
for (let index = 0; index < alphabet.length; index++) digits[alphabet.charCodeAt(index)] = index;

// LiveTranslate returns mono 24 kHz, signed 16-bit little-endian PCM.
export function liveTranslationWav(chunks: string[]) {
  const sizes = chunks.map((chunk) => {
    if (chunk.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(chunk)) throw new Error('Invalid LiveTranslate Base64');
    return chunk.length * 3 / 4 - (chunk.endsWith('==') ? 2 : chunk.endsWith('=') ? 1 : 0);
  });
  const size = sizes.reduce((total, part) => total + part, 0);
  if (!size || size % 2) throw new Error('Invalid LiveTranslate PCM');
  const wav = new Uint8Array(44 + size);
  const header = new DataView(wav.buffer);
  header.setUint32(0, 0x52494646); // RIFF
  header.setUint32(4, wav.length - 8, true);
  header.setUint32(8, 0x57415645); // WAVE
  header.setUint32(12, 0x666d7420); // fmt
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true);
  header.setUint16(22, 1, true);
  header.setUint32(24, 24000, true);
  header.setUint32(28, 48000, true);
  header.setUint16(32, 2, true);
  header.setUint16(34, 16, true);
  header.setUint32(36, 0x64617461); // data
  header.setUint32(40, size, true);
  let offset = 44;
  for (let part = 0; part < chunks.length; part++) {
    const chunk = chunks[part];
    const end = offset + sizes[part];
    for (let index = 0; index < chunk.length; index += 4) {
      const first = digits[chunk.charCodeAt(index)];
      const second = digits[chunk.charCodeAt(index + 1)];
      const third = digits[chunk.charCodeAt(index + 2)];
      const fourth = digits[chunk.charCodeAt(index + 3)];
      wav[offset++] = (first << 2) | (second >> 4);
      if (offset < end) wav[offset++] = (second << 4) | (third >> 2);
      if (offset < end) wav[offset++] = (third << 6) | fourth;
    }
  }
  return wav;
}
