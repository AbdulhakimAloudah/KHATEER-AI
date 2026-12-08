import WebSocket from "npm:ws@8.18.0";

const MODEL = "qwen3-asr-flash-realtime";
// This account's Model Studio workspace is in Singapore. Workspace-specific
// endpoints keep the API key and model request in the same region.
const WORKSPACE_ID = "ws-e1x414tt7osms8wa";
const DASH_SCOPE_HOST = `${WORKSPACE_ID}.ap-southeast-1.maas.aliyuncs.com`;
const MAX_CLIENT_EVENT_CHARS = 64_000;
const ROTATE_AFTER_MS = 110_000;

Deno.serve(async (request) => {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return Response.json({ error: "يلزم اتصال WebSocket." }, { status: 400 });
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const callerKey = request.headers.get("apikey");
  const authorization = request.headers.get("authorization") ?? "";
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1];
  if (!supabaseUrl || !callerKey || !token) {
    return Response.json({ error: "يلزم تسجيل الدخول للاتصال بخدمة الصوت." }, { status: 401 });
  }

  // Supabase's gateway verifies the function JWT; this additional check also
  // confirms that the token belongs to a real Auth user before opening Qwen.
  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: callerKey, Authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (!userResponse?.ok) {
    return Response.json({ error: "انتهت جلسة الدخول. أعد المحاولة." }, { status: 401 });
  }

  const apiKey = Deno.env.get("ALIYUN_QWEN_ASR_API_KEY");
  if (!apiKey) return Response.json({ error: "خدمة التعرف الصوتي غير مهيأة على الخادم." }, { status: 503 });

  const { socket, response } = Deno.upgradeWebSocket(request);
  const pendingEvents: string[] = [];
  let upstreamReady = false;
  let closed = false;
  let rotating = false;
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveSocketClosed!: () => void;
  const socketClosed = new Promise<void>((resolve) => { resolveSocketClosed = resolve; });
  const upstream = new WebSocket(
    `wss://${DASH_SCOPE_HOST}/api-ws/v1/realtime?model=${MODEL}`,
    {
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "OpenAI-Beta": "realtime=v1",
        "X-DashScope-WorkSpace": WORKSPACE_ID,
      },
    },
  );

  const closeBoth = (code = 1000, reason = "closed") => {
    if (closed) return;
    closed = true;
    if (closeTimer) clearTimeout(closeTimer);
    try { if (upstream.readyState === WebSocket.OPEN || upstream.readyState === WebSocket.CONNECTING) upstream.close(); } catch { /* already closed */ }
    try { if (socket.readyState === WebSocket.OPEN) socket.close(code, reason); } catch { /* already closed */ }
    resolveSocketClosed();
  };

  upstream.on("open", () => {
    upstreamReady = true;
    for (const event of pendingEvents.splice(0)) upstream.send(event);
  });
  upstream.on("message", (data) => {
    const payload = data.toString();
    if (!closed && socket.readyState === WebSocket.OPEN) socket.send(payload);
    if (rotating) {
      try {
        if (JSON.parse(payload).type === "session.finished") closeBoth(1012, "session rotation");
      } catch { /* non-JSON upstream frame */ }
    }
  });
  upstream.on("error", () => {
    if (!closed && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ type: "error", error: { message: "تعذّر الاتصال بخدمة Qwen." } }));
    }
    closeBoth(1011, "upstream error");
  });
  upstream.on("close", () => closeBoth(1011, "upstream closed"));

  socket.onmessage = (event) => {
    if (typeof event.data !== "string" || event.data.length > MAX_CLIENT_EVENT_CHARS) {
      closeBoth(1009, "event too large");
      return;
    }
    try {
      const message = JSON.parse(event.data);
      if (!message || !["session.update", "input_audio_buffer.append", "session.finish"].includes(message.type)) {
        closeBoth(1008, "unsupported event");
        return;
      }
      if (message.type === "input_audio_buffer.append" && typeof message.audio !== "string") {
        closeBoth(1008, "invalid audio event");
        return;
      }
      if (upstreamReady) upstream.send(event.data);
      else pendingEvents.push(event.data);
    } catch {
      closeBoth(1008, "invalid event");
    }
  };
  socket.onerror = () => closeBoth(1011, "client socket error");
  socket.onclose = () => closeBoth();

  // Free-plan workers have a shorter hard wall-clock limit. Rotate the live
  // session before it is forcefully stopped; the app reconnects automatically.
  closeTimer = setTimeout(() => {
    if (socket.readyState === WebSocket.OPEN) {
      rotating = true;
      socket.send(JSON.stringify({ type: "khateer.session.rotate" }));
      if (upstream.readyState === WebSocket.OPEN) {
        upstream.send(JSON.stringify({ type: "session.finish", event_id: `khateer_rotate_${Date.now()}` }));
        setTimeout(() => closeBoth(1012, "session rotation"), 4_000);
      } else {
        closeBoth(1012, "session rotation");
      }
    }
  }, ROTATE_AFTER_MS);

  EdgeRuntime.waitUntil(socketClosed);
  return response;
});
