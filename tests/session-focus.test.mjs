import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import ts from 'typescript';

function loadTypeScript(path, modules = {}) {
  const output = ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const exports = {};
  vm.runInNewContext(output, { exports, require: (name) => modules[name] });
  return exports;
}

const { suggestedFocus, toggleFocus, addCustomFocus, withoutFocus, hasFocus } = loadTypeScript('../lib/sessionFocus.ts');
const profile = (id, extra = {}) => ({ id, name: '', description: '', duties: '', skills: [], ...extra });
const asArray = (items) => Array.from(items);

test('each built-in helper has a distinct list of unselected suggestions', () => {
  const business = suggestedFocus(profile('business', { builtin: true }));
  const travel = suggestedFocus(profile('travel', { builtin: true }));
  const culture = suggestedFocus(profile('culture', { builtin: true }));
  assert.ok(business.includes('شروط الدفع'));
  assert.ok(travel.includes('الحجوزات') && !travel.includes('الشحن'));
  assert.ok(culture.includes('آداب التعامل') && !culture.includes('الأسعار'));
});

test('custom suggestions use saved skills and the profile description locally', () => {
  const suggestions = suggestedFocus(profile('custom', {
    name: 'مساعد محلي',
    description: 'يساعدني على حجز الفندق',
    skills: ['تكلفة الإفطار', ' تكلفة   الإفطار '],
  }));
  assert.equal(suggestions[0], 'تكلفة الإفطار');
  assert.ok(suggestions.includes('الحجوزات'));
  assert.equal(suggestions.filter((choice) => choice === 'تكلفة الإفطار').length, 1);
  assert.ok(suggestedFocus(profile('custom')).includes('الأسئلة المفتوحة'));
});

test('selection supports several items and can return to an empty list', () => {
  const selections = toggleFocus(toggleFocus([], 'المواعيد'), 'الأسعار');
  assert.deepEqual(asArray(selections), ['المواعيد', 'الأسعار']);
  assert.deepEqual(asArray(toggleFocus(toggleFocus(selections, 'الأسعار'), 'المواعيد')), []);
});

test('custom items trim spacing, avoid duplicates, and can be deselected or removed', () => {
  const added = addCustomFocus('  رسوم   إضافية ', ['الأسعار'], [], []);
  assert.deepEqual(asArray(added.custom), ['رسوم إضافية']);
  assert.deepEqual(asArray(added.selected), ['رسوم إضافية']);
  assert.equal(hasFocus(added.selected, 'رسوم  إضافية'), true);
  const reused = addCustomFocus(' رسوم إضافية ', added.custom, added.custom, toggleFocus(added.selected, 'رسوم إضافية'));
  assert.deepEqual(asArray(reused.custom), ['رسوم إضافية']);
  assert.deepEqual(asArray(reused.selected), ['رسوم إضافية']);
  assert.deepEqual(asArray(withoutFocus(reused.custom, 'رسوم إضافية')), []);
  assert.deepEqual(asArray(withoutFocus(reused.selected, 'رسوم إضافية')), []);
  assert.deepEqual(asArray(addCustomFocus('  ', [], [], []).selected), []);
});

test('createSession passes empty and custom focus through the existing field', async () => {
  const saved = [];
  const { createSession } = loadTypeScript('../lib/repository.ts', {
    './cloud': { ensureSupabaseSession: async () => ({ user: { id: 'user' } }) },
    './supabase': { supabase: { from(table) {
      assert.equal(table, 'khateer_sessions');
      return { insert(row) {
        saved.push(row);
        return { select: () => ({ single: async () => ({ data: row, error: null }) }) };
      } };
    } } },
  });
  const session = { title: 'لقاء', context: '', assistant_id: 'business', source_language: 'zh-CN', target_language: 'ar-SA' };
  await createSession({ ...session, focus: [] });
  await createSession({ ...session, focus: ['رسوم إضافية', 'الأسعار'] });
  assert.deepEqual(saved.map((row) => row.focus), [[], ['رسوم إضافية', 'الأسعار']]);
});
