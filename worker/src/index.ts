import { appRoute, isAppPath } from "./api";
import { authenticate } from "./auth";
import { replyLanguage, runAgent } from "./agent/agent";
import { speechFor } from "./agent/speech";
import { cleanUp, isCleanupTime, runReminders } from "./cron/reminders";
import type { Env } from "./env";
import { providersFromEnv } from "./llm/providers";
import { AllProvidersFailed } from "./llm/router";
import { removeSubscription, saveSubscription } from "./push/subscriptions";
import { isPushEndpoint, isValidSubscription, parseVapidKey, sendPush, vapidPublicKey } from "./push/webpush";
import { nowSeconds } from "./util/time";

const MAX_MESSAGE_CHARS = 2000;
const MAX_BODY_BYTES = 16_384;
const MAX_PUSH_BYTES = 4_096;

/** The body as text, or null when it is over the limit. Trusts Content-Length only to refuse early. */
async function readBody(request: Request, maxBytes: number): Promise<string | null> {
  if (Number(request.headers.get("Content-Length")) > maxBytes) return null;
  const raw = await request.text();
  return new TextEncoder().encode(raw).byteLength > maxBytes ? null : raw;
}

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
    // web/_headers only covers the app's own files. Answers are private or change, so nothing may keep them.
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", ...extra },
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

    // The public half of the push key, which a browser needs before it can sign up.
    if (url.pathname === "/api/push/key" && request.method === "GET") {
      const key = parseVapidKey(env.VAPID_KEY);
      return json({ key: key && vapidPublicKey(key) }, 200, cors);
    }

    if ((url.pathname === "/api/push/subscribe" || url.pathname === "/api/push/unsubscribe") && request.method === "POST") {
      const user = await authenticate(request, env);
      if (!user) return json({ error: "unauthorized" }, 401, cors);
      const raw = await readBody(request, MAX_PUSH_BYTES);
      if (raw === null) return json({ error: `request body exceeds ${MAX_PUSH_BYTES} bytes` }, 413, cors);
      let body: any;
      try {
        body = JSON.parse(raw);
      } catch {
        body = null;
      }
      if (url.pathname.endsWith("/unsubscribe")) {
        if (!isPushEndpoint(body?.endpoint)) return json({ error: "endpoint is required" }, 400, cors);
        await removeSubscription(env.DB, user.id, body.endpoint);
        return json({ ok: true }, 200, cors);
      }
      const sub = { endpoint: body?.endpoint, p256dh: body?.keys?.p256dh, auth: body?.keys?.auth };
      if (!isValidSubscription(sub)) return json({ error: "not a valid push subscription" }, 400, cors);
      await saveSubscription(env.DB, user.id, sub, nowSeconds());
      return json({ ok: true }, 200, cors);
    }

    // The app's Lists and Reminders tabs, its chat history and its sign-in check.
    if (isAppPath(url.pathname)) {
      const user = await authenticate(request, env);
      if (!user) return json({ error: "unauthorized" }, 401, cors);
      let body: unknown = null;
      if (request.method === "POST") {
        const raw = await readBody(request, MAX_BODY_BYTES);
        if (raw === null) return json({ error: `request body exceeds ${MAX_BODY_BYTES} bytes` }, 413, cors);
        try {
          body = JSON.parse(raw);
        } catch {
          // the route says what it needs
        }
      }
      const result = await appRoute(request.method, url.pathname, body, user, env.DB, nowSeconds());
      if (result) return json(result.body, result.status, cors);
    }

    if (url.pathname === "/api/chat" && request.method === "POST") {
      const user = await authenticate(request, env);
      if (!user) return json({ error: "unauthorized" }, 401, cors);

      const rawBody = await readBody(request, MAX_BODY_BYTES);
      if (rawBody === null) return json({ error: `request body exceeds ${MAX_BODY_BYTES} bytes` }, 413, cors);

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
              : user.lang === "ta" || replyLanguage(message) === "ta"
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

  /** Every minute: send the reminders that are due. At 03:00 IST, also delete old chat. */
  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const scheduledFor = Math.floor(controller.scheduledTime / 1000);
    if (isCleanupTime(scheduledFor)) await cleanUp(env.DB, scheduledFor).catch((err) => console.error("daily cleanup failed:", err));

    const key = parseVapidKey(env.VAPID_KEY);
    if (!key) {
      // Without a key nothing can be sent. Leave reminders waiting instead of marking them all failed.
      console.error("VAPID_KEY is missing or not valid: run npm run push:key");
      return;
    }
    const now = nowSeconds();
    const vapid = { key, subject: env.VAPID_SUBJECT ?? "https://github.com/PavanSakthivel/family-agent", headers: new Map<string, Promise<string>>() };
    const { sent, failed } = await runReminders(env.DB, now, (sub, payload) => sendPush(sub, payload, vapid, now));
    if (sent || failed) console.log(`reminders: ${sent} sent, ${failed} failed`);
  },
} satisfies ExportedHandler<Env>;
