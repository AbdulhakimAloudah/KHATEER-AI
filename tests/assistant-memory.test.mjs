import assert from 'node:assert/strict';
import test from 'node:test';
const serverModule = new URL('../supabase/functions/assistant/session-memory.ts', import.meta.url);
const { handleSavedAssistant, mergeFacts, validatedSources } = await import(serverModule.href);

const sessionId = '11111111-1111-4111-8111-111111111111';
const questionId = '22222222-2222-4222-8222-222222222222';
const segment = (index, translation = `عبارة ${index}`, batch = null) => ({
  id: `s${index}`, source_text: `第${index}句`, translation, batch_number: batch,
  created_at: new Date(1700000000000 + index * 1000).toISOString(),
});
const source = (row, quote = row.translation) => ({ segment_id: row.id, quote });

function fixture(t, rows, content = 'ماذا ورد في المحادثة؟', focus = []) {
  let memory = { revision: 0, summary: '', facts: [], batches: {} };
  let outage = false;
  const messages = [{ id: questionId, role: 'user', content, created_at: '2026-12-09T00:00:00Z', assistant_meta: {} }];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.headers.Authorization, 'Bearer user-session');
    const path = new URL(url);
    const q = path.searchParams;
    if (path.pathname.endsWith('khateer_sessions')) {
      assert.equal(q.get('id'), `eq.${sessionId}`);
      if (options.method === 'PATCH') {
        if (q.get('assistant_memory->>revision') !== `eq.${memory.revision}`) return Response.json([]);
        memory = JSON.parse(options.body).assistant_memory;
      }
      return Response.json([{ title: 'جلسة', context: '', focus, owner_id: 'user', assistant_memory: memory }]);
    }
    if (options.method !== 'POST') assert.equal(q.get('session_id'), `eq.${sessionId}`);
    if (path.pathname.endsWith('khateer_messages')) {
      if (options.method === 'POST') {
        const reply = JSON.parse(options.body);
        assert.equal(reply.owner_id, 'user');
        assert.equal(reply.session_id, sessionId);
        assert.equal(reply.assistant_meta.reply_to, questionId);
        messages.push(reply);
        return Response.json([reply]);
      }
      if (q.has('id')) return Response.json(messages.filter((m) => m.id === questionId));
      if (q.has('assistant_meta->>reply_to')) return Response.json(messages.filter((m) => m.assistant_meta.reply_to === questionId));
      return Response.json([...messages].reverse());
    }
    assert.ok(path.pathname.endsWith('khateer_segments'));
    if (outage) return Response.json({}, { status: 500 });
    let selected = rows;
    if (q.has('batch_number')) selected = rows.filter((row) => `eq.${row.batch_number}` === q.get('batch_number'));
    if (q.has('id')) selected = rows.filter((row) => q.get('id').slice(4, -1).split(',').includes(row.id));
    if (q.has('or')) selected = []; // Fixture forces the bilingual fallback.
    if (q.get('order').startsWith('created_at.desc')) selected = [...selected].reverse();
    const offset = Number(q.get('offset') ?? 0);
    return Response.json(selected.slice(offset, offset + Number(q.get('limit') ?? 500)));
  });
  const request = new Request('https://host.test/functions/v1/assistant', {
    headers: { apikey: 'publishable', Authorization: 'Bearer user-session' },
  });
  return {
    memory: () => memory, messages, setOutage: (value) => { outage = value; },
    analyze: (batchNumber, model) => handleSavedAssistant(request, { mode: 'analyze_saved', sessionId, batchNumber }, '', model, {}),
    ask: (model, searchOffset = 0) => handleSavedAssistant(request, { mode: 'question_saved', sessionId, questionId, searchOffset }, '', model, {}),
  };
}

globalThis.Deno = { env: { get: () => 'https://host.test' } };

test('sources must quote a real passage and the saved batch number wins', () => {
  const row = segment(1, 'السعر 20 يواناً للقطعة', 3);
  assert.deepEqual(validatedSources([
    { ...source(row), batch_number: 999 },
    { ...source(row), quote: 'السعر 10 يوان' },
    { ...source(row), segment_id: 'unrelated' },
  ], [row]), [{ ...source(row), batch_number: 3 }]);
});

test('new offers keep the previous price and do not promote it to an agreement', () => {
  const old = segment(1, 'عرض السعر 20 يواناً', 1);
  const updated = segment(2, 'عرض السعر 18 يواناً', 2);
  const before = mergeFacts([], [{ kind: 'proposal', text: old.translation, topic: 'السعر', source: source(old) }], 1, [old]);
  const after = mergeFacts(before, [{ kind: 'proposal', text: updated.translation, topic: 'السعر', source: source(updated), replaces: before[0].id }], 2, [updated]);
  assert.equal(after[0].replaced_by, after[1].id);
  assert.equal(after[0].source.batch_number, 1);
  assert.equal(after[1].kind, 'proposal');
  assert.equal(before[0].replaced_by, undefined);
});

test('flat analysis sources accept Arabic diacritic variation without ignoring changed numbers', () => {
  const row = segment(2, 'عرض السعر 18 يوانًا للقطعة.', 2);
  const [fact] = mergeFacts([], [{
    kind: 'proposal', topic: 'السعر', text: 'عرض السعر 18 يوانًا', segment_id: row.id, quote: '18 يواناً للقطعة',
  }], 2, [row]);
  assert.equal(fact.source.segment_id, row.id);
  assert.deepEqual(validatedSources([source(row, '1.8 يواناً للقطعة')], [row]), []);
});

test('analysis can be silent, retries a failed batch, and skips already committed work', async (t) => {
  const f = fixture(t, [segment(1, 'أهلا وسهلا', 1), segment(2, 'مغادرة الفندق الساعة 12', 2)]);
  await assert.rejects(f.analyze(2, () => { throw Error('out of order'); }), /الدفعة السابقة/);
  await f.analyze(1, async () => ({ memory_updates: [], comment: null, sources: [] }));
  assert.equal(f.memory().batches[1].comment, '');
  await assert.rejects(f.analyze(2, async () => { throw Error('provider outage'); }), /provider outage/);
  assert.equal(f.memory().batches[2].status, 'failed');
  await f.analyze(2, async (_, input) => ({
    memory_updates: [{ kind: 'stated', text: 'مغادرة الفندق الساعة 12', topic: 'المغادرة', source: source(input.segments[0]) }],
    comment: null, sources: [],
  }));
  await f.analyze(2, () => { throw Error('must not call provider again'); });
  assert.equal(f.memory().batches[2].status, 'finished');
  assert.equal(f.memory().facts.length, 1);
});

test('saved question searches past the initial window and keeps one answer after retry', async (t) => {
  const rows = Array.from({ length: 125 }, (_, i) => segment(i, i === 79 ? 'المغادرة الساعة 12' : `عبارة ${i}`));
  const f = fixture(t, rows, 'متى ينتهي الحجز؟');
  const model = async (_, input) => {
    const match = input.segments.find((row) => row.id === 's79');
    return match
      ? { status: 'grounded', answer: 'المغادرة الساعة 12', sources: [source(match)] }
      : { status: 'need_more', sources: [] };
  };
  const partial = await f.ask(model);
  assert.equal(partial.nextOffset, 72);
  const result = await f.ask(model, partial.nextOffset);
  assert.equal(result.reply.assistant_meta.sources[0].segment_id, 's79');
  assert.equal(result.reply.assistant_meta.sources[0].batch_number, null); // An old unnumbered session.
  const retry = await f.ask(() => { throw Error('must use saved answer'); });
  assert.equal(retry.reply.id, result.reply.id);
  assert.equal(f.messages.length, 2);
});

test('a retrieval outage preserves the question and differs from a completed search with no result', async (t) => {
  const f = fixture(t, [segment(1)]);
  f.setOutage(true);
  const model = async () => ({ status: 'need_more', sources: [] });
  await assert.rejects(f.ask(model), /تعذّر استرجاع/);
  assert.equal(f.messages.length, 1);
  f.setOutage(false);
  assert.equal((await f.ask(model)).reply.content, 'لا توجد معلومات بهذا الخصوص في المحادثة');
  assert.equal(f.messages.length, 2);
});

test('focus is optional and both analysis and answering consider evidence outside it', async (t) => {
  const row = segment(1, 'آخر موعد لإلغاء الحجز هو الجمعة', 1);
  const f = fixture(t, [row], 'متى آخر موعد للإلغاء؟', ['الأسعار', 'رسوم إضافية']);
  await f.analyze(1, async (instructions, input) => {
    assert.match(instructions, /لا تعاملها كشروط إلزامية أو حدود للبحث/);
    assert.deepEqual(input.focus, ['الأسعار', 'رسوم إضافية']);
    return {
      memory_updates: [{ kind: 'stated', text: row.translation, topic: 'الإلغاء', source: source(row) }],
      comment: row.translation, sources: [source(row)],
    };
  });
  const answer = await f.ask(async (instructions, input) => {
    assert.match(instructions, /أي معلومة مهمة خارجها/);
    assert.ok(input.relevant_facts.some((fact) => fact.topic === 'الإلغاء'));
    return { status: 'grounded', answer: row.translation, sources: [source(row)] };
  });
  assert.equal(answer.reply.assistant_meta.sources[0].batch_number, 1);
});

test('a session with no focus omits the field from the prompt', async (t) => {
  const f = fixture(t, [segment(1, 'أهلاً', 1)]);
  await f.analyze(1, async (instructions, input) => {
    assert.match(instructions, /اعمل وفق تخصص المساعد وسياق الجلسة/);
    assert.equal(Object.hasOwn(input, 'focus'), false);
    return { memory_updates: [], sources: [], comment: null };
  });
});
