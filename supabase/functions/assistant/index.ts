const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type ChatMessage = { role: "user" | "assistant"; content: string };
type RequestBody = {
  mode?: "interpret" | "question" | "summary";
  text?: string;
  transcript?: string;
  question?: string;
  history?: ChatMessage[];
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (request.method !== "POST") return json(405, { error: "الطريقة غير مدعومة." });

  const apiKey = Deno.env.get("DEEPSEEK_API_KEY");
  if (!apiKey) return json(503, { error: "خدمة DeepSeek غير مهيأة على الخادم." });

  let body: RequestBody;
  try {
    const raw = await request.text();
    if (raw.length > 256_000) return json(413, { error: "نص المحادثة طويل جداً." });
    body = JSON.parse(raw) as RequestBody;
  } catch {
    return json(400, { error: "تعذّر قراءة الطلب." });
  }

  const transcript = typeof body.transcript === "string" ? body.transcript.trim().slice(-24_000) : "";
  const history = Array.isArray(body.history)
    ? body.history
      .filter((item) => (item?.role === "user" || item?.role === "assistant") && typeof item.content === "string")
      .slice(-8)
      .map((item) => ({ role: item.role, content: item.content.slice(0, 3000) }))
    : [];

  let systemPrompt: string;
  let userMessage: string;
  let responseFormat: { type: "json_object" } | undefined;
  if (body.mode === "interpret") {
    const utterance = typeof body.text === "string" ? body.text.trim().slice(0, 8000) : "";
    if (!utterance) return json(400, { error: "النص المراد ترجمته فارغ." });
    systemPrompt = "أنت مترجم ومساعد سياقي لمستخدم عربي في الصين. ترجم كلام الطرف الآخر إلى عربية طبيعية وواضحة، ثم اشرح بإيجاز قصده العملي وأي موعد أو سعر أو شرط أو طلب مهم. لا تضف معلومة غير موجودة في الكلام. أعد JSON فقط بالمفتاحين translation و explanation.";
    userMessage = `الكلام الأصلي:\n${utterance}\n\nالسياق السابق للمحادثة:\n${transcript || "لا يوجد."}`;
    responseFormat = { type: "json_object" };
  } else if (body.mode === "question") {
    const question = typeof body.question === "string" ? body.question.trim().slice(0, 3000) : "";
    if (!question) return json(400, { error: "اكتب سؤالك أولاً." });
    systemPrompt = "أنت مساعد عربي يشرح محادثة مسجلة. أجب عن السؤال اعتماداً على نص المحادثة فقط. كن واضحاً ومختصراً. إذا لم يتضمن النص جواباً، قل إن المعلومة لم ترد في المحادثة ولا تخمن.";
    userMessage = `نص المحادثة:\n${transcript || "لا يوجد نص بعد."}`;
    history.push({ role: "user", content: question });
  } else if (body.mode === "summary") {
    if (!transcript) return json(400, { error: "لا توجد محادثة لتلخيصها." });
    systemPrompt = "لخّص المحادثة بالعربية في نقاط عملية: الموضوع، القرارات، المواعيد، الأسعار، الشروط، وما يحتاج المستخدم إلى فعله. لا تخترع معلومات، واذكر بوضوح إن لم يذكر النص تفصيلاً.";
    userMessage = `نص المحادثة كاملة:\n${transcript}`;
  } else {
    return json(400, { error: "نوع الطلب غير مدعوم." });
  }

  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: systemPrompt },
  ];
  if (body.mode === "question") messages.push(...history.slice(0, -1));
  messages.push({ role: "user", content: userMessage });
  if (body.mode === "question") messages.push(history.at(-1)!);

  try {
    const upstream = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-flash",
        thinking: { type: "disabled" },
        max_tokens: 1200,
        messages,
        ...(responseFormat ? { response_format: responseFormat } : {}),
      }),
      signal: AbortSignal.timeout(90_000),
    });
    const result = await upstream.json();
    if (!upstream.ok) {
      const detail = result?.error?.message;
      return json(upstream.status, { error: typeof detail === "string" ? detail : "تعذّر الاتصال بـ DeepSeek." });
    }
    const content = result?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) return json(502, { error: "أعاد DeepSeek رداً فارغاً." });

    if (body.mode === "interpret") {
      try {
        const parsed = JSON.parse(content);
        return json(200, {
          translation: typeof parsed.translation === "string" ? parsed.translation : "",
          explanation: typeof parsed.explanation === "string" ? parsed.explanation : "",
        });
      } catch {
        return json(502, { error: "تعذّر قراءة رد الترجمة." });
      }
    }
    return json(200, { answer: content.trim() });
  } catch (error) {
    return json(502, {
      error: error instanceof Error ? `تعذّر الحصول على رد من DeepSeek: ${error.message}` : "تعذّر الاتصال بـ DeepSeek.",
    });
  }
});
