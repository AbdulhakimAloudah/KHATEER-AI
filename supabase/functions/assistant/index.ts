const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

type AssistantProfile = { name?: string; description?: string; duties?: string; skills?: string[] };
type ChatMessage = { role: "user" | "assistant"; content: string };
type RequestBody = {
  mode?: "interpret" | "question" | "summary";
  stream?: boolean;
  text?: string;
  transcript?: string;
  context?: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  focus?: string[];
  assistant?: AssistantProfile;
  question?: string;
  history?: ChatMessage[];
};

function json(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" } });
}
function assistantContext(profile?: AssistantProfile) {
  if (!profile) return "";
  return `\nمهمة المساعد: ${String(profile.name ?? "مساعد").slice(0, 100)}. ${String(profile.duties ?? profile.description ?? "").slice(0, 1500)}\nمهاراته: ${(profile.skills ?? []).slice(0, 12).map((x) => String(x).slice(0, 80)).join("، ")}.`;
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
  } catch { return json(400, { error: "تعذّر قراءة الطلب." }); }

  const transcript = typeof body.transcript === "string" ? body.transcript.trim().slice(-20_000) : "";
  const context = typeof body.context === "string" ? body.context.trim().slice(0, 3000) : "";
  const profile = assistantContext(body.assistant);
  const history = Array.isArray(body.history)
    ? body.history.filter((m) => (m?.role === "user" || m?.role === "assistant") && typeof m.content === "string").slice(-8).map((m) => ({ role: m.role, content: m.content.slice(0, 2000) }))
    : [];
  let system: string;
  let user: string;
  const messages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [];
  let maxTokens = 900;

  if (body.mode === "interpret") {
    const utterance = typeof body.text === "string" ? body.text.trim().slice(0, 6000) : "";
    if (!utterance) return json(400, { error: "النص المراد ترجمته فارغ." });
    const source = String(body.sourceLanguage ?? "الصينية").slice(0, 40);
    const target = String(body.targetLanguage ?? "العربية").slice(0, 40);
    const focus = Array.isArray(body.focus) ? body.focus.slice(0, 5).join("، ") : "";
    system = `أنت مترجم فوري ومساعد سياقي. ترجم من ${source} إلى ${target} ترجمة طبيعية واضحة، وحافظ على الأرقام والعملات والمواعيد والأسماء. بعد الترجمة مباشرة اكتب سطراً جديداً يبدأ حرفياً بـ «شرح: » ثم وضح بإيجاز المقصود العملي وأي سعر أو شرط أو موعد مهم. لا تخترع معلومات، وإذا لم تكن العبارة واضحة فقل ذلك باختصار. أخرج الترجمة أولاً ثم الشرح دون مقدمات أو Markdown.${focus ? ` ركز عند الشرح على: ${focus}.` : ""}${profile}`;
    user = `السياق السابق:\n${context || transcript || "لا يوجد سياق سابق."}\n\nالعبارة الجديدة:\n${utterance}`;
    maxTokens = 500;
  } else if (body.mode === "question") {
    const question = typeof body.question === "string" ? body.question.trim().slice(0, 2500) : "";
    if (!question || !transcript) return json(400, { error: "اكتب سؤالاً عن محادثة محفوظة أولاً." });
    system = `أنت ${body.assistant?.name ?? "مساعد محادثة"}. أجب بالعربية اعتماداً على نص المحادثة والسياق المقدّم فقط. لا تخمّن، وقل بوضوح إذا لم ترد المعلومة. كن موجزاً ومباشراً.${profile}`;
    user = `السياق: ${context || "غير محدد"}\n\nنص المحادثة:\n${transcript}\n\nسؤال المستخدم: ${question}`;
    messages.push(...history.slice(0, -1));
  } else if (body.mode === "summary") {
    if (!transcript) return json(400, { error: "لا توجد محادثة لتلخيصها." });
    system = `أنت ${body.assistant?.name ?? "مساعد محادثة"}. لخّص المحادثة بالعربية في نقاط عملية: الموضوع، القرارات، الأسعار، المواعيد، الشروط، وما يحتاج المستخدم إلى فعله. لا تخترع تفاصيل، وميّز بين المعلومة المذكورة وغير المذكورة.${profile}`;
    user = `السياق: ${context || "غير محدد"}\n\nالمحادثة:\n${transcript}`;
  } else return json(400, { error: "نوع الطلب غير مدعوم." });

  const apiMessages: Array<{ role: "system" | "user" | "assistant"; content: string }> = [
    { role: "system", content: system },
    ...(body.mode === "question" ? messages : []),
    { role: "user", content: user },
  ];
  try {
    const upstream = await fetch("https://api.deepseek.com/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", thinking: { type: "disabled" }, max_tokens: maxTokens, messages: apiMessages, stream: body.mode === "interpret" && body.stream === true }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!upstream.ok) {
      const result = await upstream.json().catch(() => null);
      const detail = result?.error?.message;
      return json(upstream.status, { error: typeof detail === "string" ? detail : "تعذّر الاتصال بـ DeepSeek." });
    }
    if (body.mode === "interpret" && body.stream === true) {
      return new Response(upstream.body, { status: 200, headers: { ...corsHeaders, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform", "Connection": "keep-alive", "X-Accel-Buffering": "no" } });
    }
    const result = await upstream.json();
    const content = result?.choices?.[0]?.message?.content;
    if (typeof content !== "string" || !content.trim()) return json(502, { error: "أعاد DeepSeek رداً فارغاً." });
    return json(200, { answer: content.trim() });
  } catch (error) {
    return json(502, { error: error instanceof Error ? `تعذّر الاتصال بـ DeepSeek: ${error.message}` : "تعذّر الاتصال بـ DeepSeek." });
  }
});
