import type { KhateerAssistant, KhateerSegment } from './repository';

export type LiveLanguage = 'ar-SA' | 'zh-CN';
export type LiveDirection = { source: LiveLanguage; target: LiveLanguage };
export type DirectTurn = LiveDirection & { id: string; text: string; translation: string; createdAt: string; failed?: boolean };
export const directAssistantId = 'lub-direct';
export const directProfile: KhateerAssistant = {
  id: directAssistantId, name: 'لُب', description: 'مساعد الترجمة المباشرة',
  duties: 'أجب بالعربية بإيجاز استنادًا إلى المحادثة. وضّح ما لم يذكره المتحدثان وافصل النص المقترح عن الوقائع.',
  skills: [], builtin: true,
};
export const languageName = (language: LiveLanguage) => language === 'ar-SA' ? 'العربية' : 'الصينية';
const languageKey = 'khateer.directLanguages';
export function readDirectDirection(): LiveDirection {
  const source = localStorage.getItem(languageKey) === 'zh-CN' ? 'zh-CN' : 'ar-SA';
  return { source, target: source === 'ar-SA' ? 'zh-CN' : 'ar-SA' };
}
export function saveDirectDirection({ source }: LiveDirection) {
  localStorage.setItem(languageKey, source);
}

export function serializeDirectTurn(turn: DirectTurn): KhateerSegment {
  return {
    id: turn.id, source_text: turn.text, translation: turn.translation, created_at: turn.createdAt,
    explanation: JSON.stringify({ source: turn.source, target: turn.target }),
  };
}

export function restoreDirectTurn(segment: KhateerSegment, fallback: LiveDirection): DirectTurn {
  let direction = fallback;
  try {
    const { source, target } = JSON.parse(segment.explanation);
    if ((source === 'ar-SA' && target === 'zh-CN') || (source === 'zh-CN' && target === 'ar-SA')) {
      direction = { source, target };
    }
  } catch { /* use the original session direction */ }
  return {
    ...direction, id: segment.id, text: segment.source_text, translation: segment.translation,
    createdAt: segment.created_at, failed: !segment.translation,
  };
}
