/** The model emits status first. Only the answer string is exposed to the app. */
export function answerPreview(json: string): string {
  const match = /^\s*\{\s*"status"\s*:\s*"(?:grounded|general)"\s*,\s*"answer"\s*:\s*"/u.exec(json);
  if (!match) return '';
  const value = json.slice(match[0].length);
  let end = 0;
  while (end < value.length && value[end] !== '"') {
    if (value[end] !== '\\') { end += 1; continue; }
    if (end + 1 >= value.length) break;
    const size = value[end + 1] === 'u' ? 6 : 2;
    if (end + size > value.length) break;
    end += size;
  }
  try {
    const decoded: string = JSON.parse(`"${value.slice(0, end)}"`);
    return decoded.replace(/[\uD800-\uDBFF]$/u, '');
  } catch {
    return '';
  }
}
