import { authenticate } from "./auth";
import { replyLanguage, runAgent } from "./agent/agent";
import { speechFor } from "./agent/speech";
import type { Env } from "./env";
import { providersFromEnv } from "./llm/providers";
import { AllProvidersFailed } from "./llm/router";
import { nowSeconds } from "./util/time";

const MAX_MESSAGE_CHARS = 2000;
const MAX_BODY_BYTES = 16_384;

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const origin = request.headers.get("Origin");
  if (!origin) return {};
  const allowed = (env.ALLOWED_ORIGIN ?? "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);
  if (!allowed.includes(origin)) return {};
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}

function json(body: unknown, status: number, extra: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...extra },
  });
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);

    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors });

    if (url.pathname === "/health" && request.method === "GET") {
      return new Response("ok", { headers: { "Content-Type": "text/plain", ...cors } });
    }

    if (url.pathname === "/api/chat" && request.method === "POST") {
      const user = await authenticate(request, env);
      if (!user) return json({ error: "unauthorized" }, 401, cors);

      const contentLength = Number(request.headers.get("Content-Length"));
      if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
        return json({ error: `request body exceeds ${MAX_BODY_BYTES} bytes` }, 413, cors);
      }

      const rawBody = await request.text();
      if (new TextEncoder().encode(rawBody).byteLength > MAX_BODY_BYTES) {
        return json({ error: `request body exceeds ${MAX_BODY_BYTES} bytes` }, 413, cors);
      }

      let message: unknown;
      let source: "pwa" | "voice" | null = null;
      try {
        const parsed: unknown = JSON.parse(rawBody);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return json({ error: 'body must be JSON: {"message": "..."}' }, 400, cors);
        }
        message = (parsed as { message?: unknown }).message;
        const src = (parsed as { source?: unknown }).source;
        if (src === "pwa" || src === "voice") source = src;
      } catch {
        return json({ error: 'body must be JSON: {"message": "..."}' }, 400, cors);
      }
      if (typeof message !== "string" || !message.trim()) {
        return json({ error: "message is required" }, 400, cors);
      }
      if (message.length > MAX_MESSAGE_CHARS) {
        return json({ error: `message is longer than ${MAX_MESSAGE_CHARS} characters` }, 400, cors);
      }

      const providers = providersFromEnv(env);
      try {
        const result = await runAgent({
          db: env.DB,
          user,
          message: message.trim(),
          providers,
          now: nowSeconds(),
          source,
        });
        return json(
          {
            reply: result.reply,
            provider: result.provider,
            failedProviders: result.failedProviders,
            actions: result.actions.map((a) => ({ tool: a.name, ok: a.result.ok })),
            ...(result.speech ? { speech: result.speech } : {}),
          },
          200,
          cors,
        );
      } catch (err) {
        if (err instanceof AllProvidersFailed) {
          console.error(err.message);
          const reply =
            replyLanguage(message) === "tanglish"
              ? "Sorry, ippo badhil solla mudiyala. Konja neram kazhichu try pannunga."
              : user.lang === "ta"
              ? "மன்னிக்கவும், இப்போது பதில் சொல்ல முடியவில்லை. சிறிது நேரம் கழித்து முயற்சிக்கவும்."
              : "Sorry, I can't answer right now. Please try again in a little while.";
          return json(
            {
              reply,
              ...(source === "voice"
                ? { speech: speechFor(reply, replyLanguage(message) !== "tanglish" ? null : "சாரி, இப்போ பதில் சொல்ல முடியல. கொஞ்ச நேரம் கழிச்சு ட்ரை பண்ணுங்க.") }
                : {}),
              provider: null, failedProviders: err.attempts.map((a) => a.provider),
            },
            503,
            cors,
          );
        }
        throw err;
      }
    }

    return json({ error: "not found" }, 404, cors);
  },
} satisfies ExportedHandler<Env>;
