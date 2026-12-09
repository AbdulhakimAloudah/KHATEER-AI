type FocusProfile = { id: string; name: string; description: string; duties: string; skills: string[]; builtin?: boolean };

const defaults = {
  business: ['الأسعار', 'المنتجات', 'الشحن', 'شروط الدفع', 'التفاوض', 'جودة المنتجات'],
  travel: ['المواعيد', 'الحجوزات', 'التنقلات', 'الأماكن السياحية', 'الأسعار'],
  culture: ['العادات', 'المعاني الثقافية', 'أسلوب الحديث', 'آداب التعامل'],
};
const general = ['النقاط المهمة', 'القرارات', 'الأسئلة المفتوحة'];
const categories = [
  { pattern: /تجار|تفاوض|شحن|مورد|منتج|business|supplier|shipping|贸易|物流/iu, items: defaults.business },
  { pattern: /سياح|سفر|حجز|فندق|تنقل|travel|hotel|booking|旅游|酒店/iu, items: defaults.travel },
  { pattern: /ثقاف|عادات|آداب|culture|etiquette|文化/iu, items: defaults.culture },
  { pattern: /تعليم|دراس|مدرس|جامع|education|school|university|教育/iu, items: ['المواعيد', 'المتطلبات', 'الواجبات'] },
];

export const focusLabel = (text: string) => text.trim().replace(/\s+/gu, ' ');
const focusKey = (text: string) => focusLabel(text).normalize('NFKC').toLowerCase();

export function uniqueFocus(values: string[]): string[] {
  const seen = new Set<string>();
  return values.map(focusLabel).filter((label) => {
    const key = focusKey(label);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function suggestedFocus(profile: FocusProfile): string[] {
  if (profile.builtin && Object.hasOwn(defaults, profile.id)) return defaults[profile.id as keyof typeof defaults];
  const description = [profile.name, profile.description, profile.duties].join(' ');
  const matches = categories.filter(({ pattern }) => pattern.test(description)).flatMap(({ items }) => items);
  return uniqueFocus([...profile.skills, ...matches, ...general]).slice(0, 6);
}

export function withoutFocus(values: string[], value: string): string[] {
  return values.filter((item) => focusKey(item) !== focusKey(value));
}

export function hasFocus(values: string[], value: string): boolean {
  return values.some((item) => focusKey(item) === focusKey(value));
}

export function toggleFocus(values: string[], value: string): string[] {
  const remaining = withoutFocus(values, value);
  return remaining.length < values.length ? remaining : uniqueFocus([...values, value]);
}

export function addCustomFocus(value: string, visible: string[], custom: string[], selected: string[]) {
  const label = focusLabel(value);
  if (!label) return { custom, selected };
  const existing = visible.find((item) => focusKey(item) === focusKey(label));
  return {
    custom: existing ? custom : uniqueFocus([...custom, label]),
    selected: uniqueFocus([...selected, existing ?? label]),
  };
}
