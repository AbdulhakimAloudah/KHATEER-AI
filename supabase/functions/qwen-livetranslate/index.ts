import WebSocket from "npm:ws@8.18.0";

const model = "qwen3.8-livetranslate-flash-realtime";
const rotateAfterMs = 110_000;
const targets = { "ar-SA": "ar", "zh-CN": "zh" } as const;

Deno.serve(async (request) => {
  if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
    return Response.json({ error: "WebSocket required" }, { status: 400 });
  }
  const url = Deno.env.get("SUPABASE_URL");
  const apikey = request.headers.get("apikey");
  const authorization = request.headers.get("authorization");
  if (!url || !apikey || !authorization?.match(/^Bearer\s+\S+$/i)) {
    return Response.json({ error: "Authentication required" }, { status: 401 });
  }
  const user = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey, authorization },
  }).catch(() => null);
  if (!user?.ok) return Response.json({ error: "Invalid session" }, { status: 401 });
  await user.body?.cancel();

  const apiKey = Deno.env.get("ALIYUN_QWEN_LIVE_API_KEY") || Deno.env.get("ALIYUN_QWEN_ASR_API_KEY");
  const workspace = Deno.env.get("ALIYUN_QWEN_LIVE_WORKSPACE") || "ws-e1x414tt7osms8wa";
  const region = Deno.env.get("ALIYUN_QWEN_LIVE_REGION") || "ap-southeast-1";
  if (!apiKey || !/^ws-[a-z0-9]+$/.test(workspace) || !["ap-southeast-1", "cn-beijing"].includes(region)) {
    return Response.json({ error: "LiveTranslate is not configured" }, { status: 503 });
  }
  const { socket, response } = Deno.upgradeWebSocket(request);
  const endpoint = `wss://${workspace}.${region}.maas.aliyuncs.com/api-ws/v1/realtime?model=${model}`;
  let upstream: WebSocket | undefined;
  let state: "connecting" | "created" | "configuring" | "ready" | "finishing" = "connecting";
  let rotating = false;
  let closed = false;
  let rotateTimer: ReturnType<typeof setTimeout>;
  let finishTimer: ReturnType<typeof setTimeout>;
  let resolve!: () => void;
  const lifetime = new Promise<void>((done) => { resolve = done; });
  const send = (payload: string) => {
    if (!closed && socket.readyState === WebSocket.OPEN) socket.send(payload);
  };
  const close = (code = 1000, reason = "closed") => {
    if (closed) return;
    closed = true;
    clearTimeout(rotateTimer);
    clearTimeout(finishTimer);
    upstream?.terminate();
    if (socket.readyState === WebSocket.OPEN) socket.close(code, reason);
    resolve();
  };
  const finish = () => {
    state = "finishing";
    upstream?.send(JSON.stringify({ type: "session.finish", event_id: `finish_${Date.now()}` }));
    finishTimer = setTimeout(() => close(1011, "finish timed out"), 8_000);
  };

  socket.onopen = () => {
    upstream = new WebSocket(endpoint, {
      headers: { Authorization: `Bearer ${apiKey}`, "X-DashScope-WorkSpace": workspace },
      handshakeTimeout: 10_000,
    });
    upstream.on("message", (data) => {
      const payload = data.toString();
      let type: string;
      try { ({ type } = JSON.parse(payload)); }
      catch { close(1011, "invalid upstream event"); return; }
      if (type === "session.created") state = "created";
      if (type === "session.updated") state = "ready";
      send(payload);
      if (type === "session.finished") close(rotating ? 1012 : 1000, rotating ? "session rotation" : "finished");
    });
    upstream.on("unexpected-response", (_request, reply) => {
      const code = reply.statusCode === 401 ? "InvalidApiKey" : reply.statusCode === 403 ? "AccessDenied" : "UpstreamHandshake";
      reply.resume();
      send(JSON.stringify({ type: "error", error: { code } }));
      close(1011, "upstream handshake failed");
    });
    upstream.on("error", () => close(1011, "upstream error"));
    upstream.on("close", () => close(1011, "upstream closed"));
    rotateTimer = setTimeout(() => {
      if (state !== "ready") return;
      rotating = true;
      send(JSON.stringify({ type: "khateer.session.rotate" }));
      finishTimer = setTimeout(() => close(1011, "rotation timed out"), 3_000);
    }, rotateAfterMs);
  };
  socket.onmessage = ({ data }) => {
    if (typeof data !== "string" || data.length > 8_000) { close(1009, "frame too large"); return; }
    try {
      const event = JSON.parse(data);
      if (event.type === "khateer.configure" && state === "created" &&
          (event.target === "ar-SA" || event.target === "zh-CN")) {
        state = "configuring";
        upstream?.send(JSON.stringify({
          type: "session.update",
          event_id: event.event_id,
          session: {
            input_modalities: ["audio"],
            output_modalities: event.audio_output === true ? ["text", "audio"] : ["text"],
            audio: { input: { format: { type: "pcm", sample_rate: 16000 }, turn_detection: { type: "speaker_detection" } } },
            translation: { language: targets[event.target as keyof typeof targets] },
          },
        }));
      } else if (state === "ready" && event.type === "input_audio_buffer.append" &&
                 typeof event.audio === "string" && /^[A-Za-z0-9+/]+={0,2}$/.test(event.audio)) {
        upstream?.send(JSON.stringify({ type: event.type, event_id: event.event_id, audio: event.audio }));
      } else if (state === "ready" && event.type === "session.finish") {
        clearTimeout(finishTimer);
        clearTimeout(rotateTimer);
        finish();
      } else if (!rotating) {
        close(1008, "unexpected event");
      }
    } catch {
      close(1008, "invalid event");
    }
  };
  socket.onerror = () => close(1011, "client socket error");
  socket.onclose = () => close();
  EdgeRuntime.waitUntil(lifetime);
  return response;
});
