import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 3000);
const apiKey = process.env.DEEPSEEK_API_KEY;
const maxUploadBytes = 8 * 1024 * 1024;
const maxAssistantBytes = 256 * 1024;

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

async function readJson(request, maxBytes) {
  const chunks = [];
  let length = 0;
  for await (const chunk of request) {
    length += chunk.length;
    if (length > maxBytes) throw new Error('REQUEST_TOO_LARGE');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function callAssistant(messages, responseFormat) {
  const upstream = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${apiKey}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      model: 'deepseek-flash',
      thinking: { type: 'disabled' },
      max_tokens: 1200,
      messages,
      ...(responseFormat ? { response_format: responseFormat } : {}),
    }),
    signal: AbortSignal.timeout(90 * 1000),
  });
  const result = await upstream.json();
  if (!upstream.ok) {
    throw new Error(result.error?.message ?? `DeepSeek returned HTTP ${upstream.status}.`);
  }
  const content = result.choices?.[0]?.message?.content;
  if (typeof content !== 'string' || !content.trim()) throw new Error('DeepSeek returned an empty answer.');
  return content.trim();
}

async function handleAssistant(request, response) {
  if (!apiKey) {
    sendJson(response, 503, { error: 'أضف DEEPSEEK_API_KEY إلى ملف .env ثم أعد تشغيل الخادم.' });
    request.resume();
    return;
  }

  try {
    const body = await readJson(request, maxAssistantBytes);
    const mode = body.mode;
    const transcript = typeof body.transcript === 'string' ? body.transcript.trim() : '';
    const history = Array.isArray(body.history)
      ? body.history.filter((item) => ['user', 'assistant'].includes(item?.role) && typeof item?.content === 'string')
        .slice(-8).map(({ role, content }) => ({ role, content: content.slice(0, 3000) }))
      : [];

    let systemPrompt;
    let userMessage;
    let responseFormat;
    if (mode === 'interpret') {
      const utterance = typeof body.text === 'string' ? body.text.trim() : '';
      if (!utterance) return sendJson(response, 400, { error: 'النص المراد ترجمته فارغ.' });
      systemPrompt = 'أنت مترجم ومساعد سياقي لمستخدم عربي في الصين. ترجم كلام الطرف الآخر إلى عربية طبيعية وواضحة، ثم اشرح بإيجاز قصده العملي وأي موعد أو سعر أو شرط أو طلب مهم. لا تضف معلومة غير موجودة في الكلام. أعد JSON فقط بالمفاتيح translation و explanation.';
      userMessage = `الكلام الأصلي:\n${utterance}\n\nالسياق السابق للمحادثة:\n${transcript || 'لا يوجد.'}`;
      responseFormat = { type: 'json_object' };
    } else if (mode === 'question') {
      const question = typeof body.question === 'string' ? body.question.trim() : '';
      if (!question) return sendJson(response, 400, { error: 'اكتب سؤالك أولاً.' });
      systemPrompt = 'أنت مساعد عربي يشرح محادثة مسجلة. أجب عن السؤال اعتماداً على نص المحادثة فقط. كن واضحاً ومختصراً. إذا لم يتضمن النص جواباً، قل إن المعلومة لم ترد في المحادثة ولا تخمن.';
      userMessage = `نص المحادثة:\n${transcript || 'لا يوجد نص بعد.'}`;
      history.push({ role: 'user', content: question });
    } else if (mode === 'summary') {
      if (!transcript) return sendJson(response, 400, { error: 'لا توجد محادثة لتلخيصها.' });
      systemPrompt = 'لخّص المحادثة بالعربية في نقاط عملية: الموضوع، القرارات، المواعيد، الأسعار، الشروط، وما يحتاج المستخدم إلى فعله. لا تخترع معلومات، واذكر بوضوح إن لم يذكر النص تفصيلاً.';
      userMessage = `نص المحادثة كاملة:\n${transcript}`;
    } else {
      return sendJson(response, 400, { error: 'نوع الطلب غير مدعوم.' });
    }

    const messages = [{ role: 'system', content: systemPrompt }];
    if (mode === 'question') messages.push(...history.slice(0, -1));
    messages.push({ role: 'user', content: userMessage });
    if (mode === 'question') messages.push(history.at(-1));
    const content = await callAssistant(messages, responseFormat);

    if (mode === 'interpret') {
      try {
        const parsed = JSON.parse(content);
        return sendJson(response, 200, {
          translation: typeof parsed.translation === 'string' ? parsed.translation : '',
          explanation: typeof parsed.explanation === 'string' ? parsed.explanation : '',
        });
      } catch {
        return sendJson(response, 502, { error: 'تعذّر قراءة رد الترجمة.' });
      }
    }
    sendJson(response, 200, { answer: content });
  } catch (error) {
    if (error instanceof Error && error.message === 'REQUEST_TOO_LARGE') {
      return sendJson(response, 413, { error: 'نص المحادثة طويل جداً.' });
    }
    sendJson(response, 502, {
      error: error instanceof Error ? `تعذّر الحصول على رد من DeepSeek: ${error.message}` : 'تعذّر الاتصال بـ DeepSeek.',
    });
  }
}

const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    sendJson(response, 200, { ok: true, deepSeekKeyConfigured: Boolean(apiKey) });
    return;
  }

  if (request.method === 'POST' && request.url === '/assistant') {
    await handleAssistant(request, response);
    return;
  }

  if (request.method !== 'POST' || request.url !== '/asr') {
    sendJson(response, 404, { error: 'المسار غير موجود.' });
    return;
  }

  if (!apiKey) {
    sendJson(response, 503, { error: 'أضف DEEPSEEK_API_KEY إلى ملف .env بجانب package.json ثم أعد تشغيل خادم API.' });
    request.resume();
    return;
  }

  const contentType = request.headers['content-type'];
  if (!contentType?.startsWith('multipart/form-data;')) {
    sendJson(response, 400, { error: 'يجب إرسال الملف بصيغة multipart/form-data.' });
    request.resume();
    return;
  }

  try {
    const chunks = [];
    let length = 0;
    for await (const chunk of request) {
      length += chunk.length;
      if (length > maxUploadBytes) {
        sendJson(response, 413, { error: 'التسجيل أكبر من الحد المسموح به (8 ميغابايت).' });
        request.destroy();
        return;
      }
      chunks.push(chunk);
    }

    const upstream = await fetch('https://api.deepseek.com/v1/tools/asr', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': contentType,
      },
      body: Buffer.concat(chunks),
      signal: AbortSignal.timeout(10 * 60 * 1000),
    });
    const resultText = await upstream.text();
    response.writeHead(upstream.status, {
      'content-type': upstream.headers.get('content-type') ?? 'application/json; charset=utf-8',
    });
    response.end(resultText);
  } catch (error) {
    sendJson(response, 502, {
      error: error instanceof Error ? `تعذّر الاتصال بـ DeepSeek: ${error.message}` : 'تعذّر الاتصال بـ DeepSeek.',
    });
  }
});

const host = process.env.HOST ?? '0.0.0.0';
server.listen(port, host, () => {
  console.log(`KHATEER AI ASR proxy listening on http://${host}:${port}`);
});
