import { afterEach, describe, expect, it, vi } from "vitest";
import { sha256Hex, type User } from "../src/auth";
import type { Env } from "../src/env";
import worker from "../src/index";
import { makeDb } from "./helpers/d1";

const VALID_TOKEN = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6";

async function makeEnv(opts: { user?: User | null; ai?: Ai; allowedOrigin?: string; groqKey?: string } = {}): Promise<Env> {
  const user = opts.user === undefined ? { id: 1, name: "Pavan", lang: "en" as const, daily_limit: null } : opts.user;
  const t = makeDb();
  if (user) t.addUser(user.name, user.lang, await sha256Hex(VALID_TOKEN));
  const db = t.db;

  return {
    DB: db,
    AI: opts.ai,
    ALLOWED_ORIGIN: opts.allowedOrigin ?? "https://family-agent.pages.dev, http://localhost:8788",
    DAILY_LIMIT: "50",
    GROQ_API_KEY: opts.groqKey,
    GEMINI_MODEL: "gemini-3.5-flash-lite",
    GROQ_MODEL: "openai/gpt-oss-120b",
    OPENROUTER_MODEL: "google/gemma-4-31b-it:free",
    WORKERS_AI_MODEL: "@cf/google/gemma-4-26b-a4b-it",
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("worker fetch", () => {
  it("answers /health and sets CORS only for allowed origins", async () => {
    const env = await makeEnv();

    const allowed = await worker.fetch(
      new Request("https://worker.test/health", { headers: { Origin: "http://localhost:8788" } }),
      env,
    );
    expect(allowed.status).toBe(200);
    expect(await allowed.text()).toBe("ok");
    expect(allowed.headers.get("Access-Control-Allow-Origin")).toBe("http://localhost:8788");

    const denied = await worker.fetch(
      new Request("https://worker.test/health", { headers: { Origin: "https://evil.test" } }),
      env,
    );
    expect(denied.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("returns 204 for OPTIONS preflight", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/api/chat", {
        method: "OPTIONS",
        headers: { Origin: "https://family-agent.pages.dev" },
      }),
      await makeEnv(),
    );
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://family-agent.pages.dev");
  });

  it("returns 401 on /api/chat without a valid user token", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/api/chat", {
        method: "POST",
        body: JSON.stringify({ message: "hi" }),
      }),
      await makeEnv({ user: null }),
    );
    expect(res.status).toBe(401);
  });

  it("validates JSON object, required message, max length, and max body size", async () => {
    const env = await makeEnv();
    const post = (body: string, extraHeaders: Record<string, string> = {}) =>
      worker.fetch(
        new Request("https://worker.test/api/chat", {
          method: "POST",
          headers: { Authorization: `Bearer ${VALID_TOKEN}`, ...extraHeaders },
          body,
        }),
        env,
      );

    expect((await post("not json")).status).toBe(400);
    expect((await post("null")).status).toBe(400);
    expect((await post("[]")).status).toBe(400);
    expect((await post(JSON.stringify({ message: "   " }))).status).toBe(400);
    expect((await post(JSON.stringify({ message: "x".repeat(2001) }))).status).toBe(400);
    expect((await post(JSON.stringify({ message: "x".repeat(20_000) }))).status).toBe(413);
    expect((await post("{}", { "Content-Length": "99999" })).status).toBe(413);
  });

  it("returns reply, provider, and failedProviders on failover success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("rate limited", { status: 429 })),
    );
    const ai = { run: vi.fn(async () => ({ response: `{"reply":"Vanakkam!"}` })) } as unknown as Ai;
    const res = await worker.fetch(
      new Request("https://worker.test/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      }),
      await makeEnv({ groqKey: "test-groq-key", ai }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      reply: "Vanakkam!",
      provider: "workers-ai",
      failedProviders: ["groq"],
      actions: [],
    });
  });

  it("returns localized 503 when all providers fail", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      }),
      await makeEnv({ user: { id: 2, name: "Amma", lang: "ta", daily_limit: null } }),
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { reply: string; provider: null; failedProviders: string[] };
    expect(body.provider).toBeNull();
    expect(body.failedProviders).toEqual([]);
    expect(body.reply).toContain("மன்னிக்கவும்");
  });

  it("saves a prefilter command end to end and reports the action", async () => {
    const env = await makeEnv();
    const res = await worker.fetch(
      new Request("https://worker.test/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: "spent 450 on vegetables", source: "voice" }),
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      reply: "Noted, ₹450 for vegetables.",
      provider: "prefilter",
      failedProviders: [],
      actions: [{ tool: "add_expense", ok: true }],
      speech: { text: "Noted, ₹450 for vegetables.", lang: "en-IN" },
    });
    const saved = await env.DB.prepare("SELECT amount_paise FROM expenses").first();
    expect(saved).toEqual({ amount_paise: 45000 });
    const src = await env.DB.prepare("SELECT DISTINCT source FROM chat_messages").all();
    expect(src.results).toEqual([{ source: "voice" }]);
  });

  it("returns 404 for unknown routes", async () => {
    const res = await worker.fetch(new Request("https://worker.test/nope"), await makeEnv());
    expect(res.status).toBe(404);
  });
});

describe("push routes and the minute job", () => {
  const PUBLIC = "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8"; // RFC 8291's example key
  const VAPID = JSON.stringify({ kty: "EC", crv: "P-256", x: "_jP0qw3qcZFNtVgj9ztUlI9BMG2SBzLbuaWaUyhkgiA", y: "Dll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8", d: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw" });
  const good = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: PUBLIC, auth: "BTBZMqHH6r4Tts7J_aSIgg" } };
  const call = (env: Env, path: string, body?: unknown, token = VALID_TOKEN) =>
    worker.fetch(
      new Request(`https://worker.test${path}`, body === undefined ? {} : { method: "POST", headers: { Authorization: `Bearer ${token}` }, body: typeof body === "string" ? body : JSON.stringify(body) }),
      env,
    );
  const subs = async (env: Env) => (await env.DB.prepare("SELECT user_id, endpoint FROM push_subscriptions").all()).results;
  const tick = (env: Env, at = Date.now()) => worker.scheduled({ scheduledTime: at, cron: "* * * * *", noRetry() {} } as unknown as ScheduledController, env);

  it("gives out only the public key", async () => {
    const env = { ...(await makeEnv()), VAPID_KEY: VAPID };
    const text = await (await call(env, "/api/push/key")).text();
    expect(text).toBe(JSON.stringify({ key: PUBLIC }));
    expect(await (await call(await makeEnv(), "/api/push/key")).json()).toEqual({ key: null });
  });

  it("signs a device up and off again, only for a logged-in person and a real push service", async () => {
    const env = await makeEnv();
    expect((await call(env, "/api/push/subscribe", good, "x".repeat(32))).status).toBe(401);
    for (const bad of ["not json", {}, { ...good, endpoint: "https://evil.test/x" }, { endpoint: good.endpoint }, null]) expect((await call(env, "/api/push/subscribe", bad)).status).toBe(400);
    expect((await call(env, "/api/push/subscribe", "x".repeat(5000))).status).toBe(413);
    expect(await subs(env)).toEqual([]);
    expect((await call(env, "/api/push/subscribe", good)).status).toBe(200);
    expect((await call(env, "/api/push/subscribe", good)).status).toBe(200);
    expect(await subs(env)).toEqual([{ user_id: 1, endpoint: good.endpoint }]);
    expect((await call(env, "/api/push/unsubscribe", {})).status).toBe(400);
    expect((await call(env, "/api/push/unsubscribe", good)).status).toBe(200);
    expect(await subs(env)).toEqual([]);
  });

  it("measures a push sign-up in bytes, and refuses a big one before reading it", async () => {
    const env = await makeEnv();
    expect((await call(env, "/api/push/subscribe", "அ".repeat(2000))).status).toBe(413); // 2,000 letters, 6,000 bytes
    const said = new Request("https://worker.test/api/push/unsubscribe", { method: "POST", headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Length": "99999" }, body: JSON.stringify(good) });
    const read = vi.spyOn(said, "text");
    expect((await worker.fetch(said, env)).status).toBe(413);
    expect(read).not.toHaveBeenCalled();
  });

  it("says sorry in the language of the message when no LLM answers", async () => {
    const env = await makeEnv(); // an English profile, no providers
    const sorry = async (message: string) => ((await (await call(env, "/api/chat", { message })).json()) as { reply: string }).reply;
    expect(await sorry("நாளைக்கு என்ன இருக்கு")).toContain("மன்னிக்கவும்");
    expect(await sorry("naalaiku enna iruku")).toContain("badhil solla mudiyala");
    expect(await sorry("what is on for tomorrow")).toContain("I can't answer");
  });

  it("serves the test page only on the test app", async () => {
    const live = await makeEnv();
    const test = { ...live, PUSH_TEST_PAGE: "1" };
    for (const path of ["/push-test", "/push-test.js", "/push-test-sw.js", "/push-test.webmanifest"]) {
      expect((await call(live, path)).status).toBe(404);
      expect((await call(test, path)).status).toBe(200);
    }
    expect((await call(test, "/constructor")).status).toBe(404);
  });

  it("sends a due reminder from the minute job, and waits when there is no key yet", async () => {
    const env = await makeEnv();
    const due = Math.floor(Date.now() / 1000) - 5;
    await env.DB.prepare("INSERT INTO reminders (created_by, recipient_id, text, due_at, created_at) VALUES (1, 1, 'x', ?1, 0)").bind(due).run();
    await call(env, "/api/push/subscribe", good);
    const status = async () => (await env.DB.prepare("SELECT status FROM reminders").first<{ status: string }>())?.status;
    const fetched = vi.fn(async () => new Response("", { status: 201 }));
    vi.stubGlobal("fetch", fetched);
    await tick(env);
    expect(await status()).toBe("pending");
    await tick({ ...env, VAPID_KEY: VAPID });
    expect(await status()).toBe("sent");
    await tick({ ...env, VAPID_KEY: VAPID });
    expect(fetched).toHaveBeenCalledTimes(1);
  });
});
