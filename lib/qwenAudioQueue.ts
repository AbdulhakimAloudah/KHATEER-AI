const maxFrames = 100;
const maxEncodedBytes = 450_000;

export function createQwenAudioQueue() {
  const frames: string[] = [];
  let bytes = 0;

  return {
    get length() { return frames.length; },
    append(audio: string) {
      if (frames.length >= maxFrames || bytes + audio.length > maxEncodedBytes) return false;
      frames.push(audio);
      bytes += audio.length;
      return true;
    },
    drain(send: (audio: string) => void, limit = Infinity) {
      while (frames.length && limit-- > 0) {
        const audio = frames[0];
        send(audio);
        frames.shift();
        bytes -= audio.length;
      }
    },
    clear() {
      frames.length = 0;
      bytes = 0;
    },
  };
}
