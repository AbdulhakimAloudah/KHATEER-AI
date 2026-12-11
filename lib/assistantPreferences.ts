export const fontOptions = [
  { id: 'small', label: 'صغير', offset: -2 },
  { id: 'medium', label: 'متوسط', offset: 0 },
  { id: 'large', label: 'كبير', offset: 2 },
  { id: 'largest', label: 'كبير جداً', offset: 4 },
] as const;
export type ConversationFont = typeof fontOptions[number]['id'];

const fontKey = 'khateer.conversation.font';
const splitKey = 'khateer.conversation.split';
const pinyinKey = 'khateer.conversation.pinyin';

export const readPinyin = () => localStorage.getItem(pinyinKey) === 'true';
export const savePinyin = (visible: boolean) => localStorage.setItem(pinyinKey, String(visible));

export function readConversationFont(): ConversationFont {
  const stored = localStorage.getItem(fontKey);
  return fontOptions.find(({ id }) => id === stored)?.id ?? 'medium';
}

export function saveConversationFont(font: ConversationFont) {
  localStorage.setItem(fontKey, font);
}

export function conversationFontOffset(font: ConversationFont) {
  return fontOptions.find(({ id }) => id === font)?.offset ?? 0;
}

const clampRatio = (ratio: number) => Math.min(0.8, Math.max(0.2, ratio));

export function readConversationSplit() {
  const stored = localStorage.getItem(splitKey);
  const ratio = Number(stored);
  return stored?.trim() && Number.isFinite(ratio) ? clampRatio(ratio) : 0.5;
}

export function saveConversationSplit(ratio: number) {
  localStorage.setItem(splitKey, String(clampRatio(ratio)));
}

export function splitBounds(height: number) {
  const total = Math.max(0, height);
  const recordingDock = 60;
  const compactUpper = Math.min(80, Math.max(recordingDock, total - 24));
  const upperMinimum = Math.min(total, Math.max(compactUpper, Math.min(104, total * 0.58)));
  const lowerMinimum = Math.min(56, total * 0.42, total - upperMinimum);
  const minimum = Math.max(total * 0.2, upperMinimum);
  return {
    min: minimum,
    max: Math.max(minimum, Math.min(total * 0.8, total - lowerMinimum)),
  };
}

export function transcriptHeight(height: number, ratio: number, centeredMic = false) {
  if (centeredMic) {
    const minimum = Math.min(100, height * 0.42);
    return Math.max(minimum, Math.min(height - minimum, height * clampRatio(ratio)));
  }
  const { min, max } = splitBounds(height);
  return Math.min(max, Math.max(min, height * clampRatio(ratio)));
}
