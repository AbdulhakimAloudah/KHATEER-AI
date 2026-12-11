import { pinyin } from 'pinyin-pro';

export const hasHanzi = (text: string) => /\p{Script=Han}/u.test(text);

export function chinesePronunciation(text: string) {
  if (!hasHanzi(text)) return '';
  return pinyin(text, { toneType: 'symbol', nonZh: 'removed' }).trim();
}

export const revealSteps = (text: string) =>
  text.match(/\p{Script=Han}|[^\s\p{Script=Han}]+\s*|\s+/gu) ?? [];
