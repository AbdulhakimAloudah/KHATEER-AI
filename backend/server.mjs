import { createServer } from 'node:http';

const port = Number(process.env.PORT ?? 3000);
const apiKey = process.env.DEEPSEEK_API_KEY;
const maxUploadBytes = 9 * 1024 * 1024;

function sendJson(response, status, body) {
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(body));
}

const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    sendJson(response, 200, { ok: true, deepSeekKeyConfigured: Boolean(apiKey) });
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
