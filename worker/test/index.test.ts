import { afterEach, describe, expect, it, vi } from "vitest";
import type { User } from "../src/auth";
import type { Env } from "../src/env";
import worker from "../src/index";

const VALID_TOKEN = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6";

function makeEnv(opts: { user?: User | null; ai?: Ai; allowedOrigin?: string; groqKey?: string } = {}): Env {
  const user = opts.user === undefined ? { id: 1, name: "Pavan", lang: "en", daily_limit: null } : opts.user;
  const db = {
    prepare: () => ({
      bind: () => ({
        first: async () => user,
      }),
    }),
  } as unknown as D1Database;

  return {
    DB: db,
    AI: opts.ai,
    ALLOWED_ORIGIN: opts.allowedOrigin ?? "https://family-agent.pages.dev, http://localhost:8788",
    DAILY_LIMIT: "200",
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
    const env = makeEnv();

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
      makeEnv(),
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
      makeEnv({ user: null }),
    );
    expect(res.status).toBe(401);
  });

  it("validates JSON object, required message, max length, and max body size", async () => {
    const env = makeEnv();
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
    const ai = { run: vi.fn(async () => ({ response: "Vanakkam!" })) } as unknown as Ai;
    const res = await worker.fetch(
      new Request("https://worker.test/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      }),
      makeEnv({ groqKey: "test-groq-key", ai }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      reply: "Vanakkam!",
      provider: "workers-ai",
      failedProviders: ["groq"],
    });
  });

  it("returns localized 503 when all providers fail", async () => {
    const res = await worker.fetch(
      new Request("https://worker.test/api/chat", {
        method: "POST",
        headers: { Authorization: `Bearer ${VALID_TOKEN}`, "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      }),
      makeEnv({ user: { id: 2, name: "Amma", lang: "ta", daily_limit: null } }),
    );
    expect(res.status).toBe(503);
    const body = (await res.json()) as { reply: string; provider: null; failedProviders: string[] };
    expect(body.provider).toBeNull();
    expect(body.failedProviders).toEqual([]);
    expect(body.reply).toContain("மன்னிக்கவும்");
  });

  it("returns 404 for unknown routes", async () => {
    const res = await worker.fetch(new Request("https://worker.test/nope"), makeEnv());
    expect(res.status).toBe(404);
  });
});
