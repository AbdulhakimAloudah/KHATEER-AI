export type SseEvent = { event: string; data: string };

export async function readSse(body: ReadableStream<Uint8Array>, receive: (event: SseEvent) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  function consume(chunk: string) {
    pending += chunk;
    const frames = pending.split(/\r?\n\r?\n/);
    pending = frames.pop() ?? '';
    for (const frame of frames) {
      let event = 'message';
      const data: string[] = [];
      for (const line of frame.split(/\r?\n/)) {
        if (line.startsWith('event:')) event = line.slice(6).trim();
        if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
      }
      if (data.length) receive({ event, data: data.join('\n') });
    }
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      consume(decoder.decode(value, { stream: true }));
    }
    consume(decoder.decode());
    if (pending.trim()) consume('\n\n');
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
}
