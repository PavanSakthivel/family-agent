import { describe, expect, it, vi } from "vitest";
import type { Env } from "../src/env";
import { openAICompatible, providersFromEnv, workersAI } from "../src/llm/providers";
import { AllProvidersFailed, route } from "../src/llm/router";
import { type Provider, ProviderError } from "../src/llm/types";

const msgs = [{ role: "user" as const, content: "hi" }];

const ok = (name: string, text = `hello from ${name}`): Provider => ({ name, complete: async () => text });
const failing = (name: string, status: number): Provider => ({
  name,
  complete: async () => {
    throw new ProviderError(name, status, `HTTP ${status}`);
  },
});
const hanging = (name: string): Provider => ({ name, complete: () => new Promise(() => {}) });

describe("route", () => {
  it("uses the first provider when it works", async () => {
    const r = await route(msgs, [ok("gemini"), ok("groq")]);
    expect(r.provider).toBe("gemini");
    expect(r.attempts).toEqual([]);
  });

  it("fails over on 429 and 5xx", async () => {
    const r = await route(msgs, [failing("gemini", 429), failing("groq", 503), ok("openrouter")]);
    expect(r.provider).toBe("openrouter");
    expect(r.attempts.map((a) => a.provider)).toEqual(["gemini", "groq"]);
  });

  it("fails over on a timeout", async () => {
    const r = await route(msgs, [hanging("gemini"), ok("groq")], { timeoutMs: 20 });
    expect(r.provider).toBe("groq");
    expect(r.attempts[0].error).toMatch(/timeout/);
  });

  it("fails over on a thrown network error", async () => {
    const boom: Provider = { name: "gemini", complete: async () => { throw new TypeError("fetch failed"); } };
    const r = await route(msgs, [boom, ok("groq")]);
    expect(r.provider).toBe("groq");
  });

  it("throws AllProvidersFailed with every attempt when all fail", async () => {
    const err = await route(msgs, [failing("gemini", 429), failing("groq", 500)]).catch((e) => e);
    expect(err).toBeInstanceOf(AllProvidersFailed);
    expect(err.attempts).toHaveLength(2);
  });

  it("throws when no providers are configured", async () => {
    await expect(route(msgs, [])).rejects.toBeInstanceOf(AllProvidersFailed);
  });

  it("skips middle providers once totalTimeoutMs is used up, but still tries the last one", async () => {
    const third = vi.fn(async () => "late");
    const r = await route(
      msgs,
      [hanging("gemini"), hanging("groq"), { name: "openrouter", complete: third }, ok("workers-ai")],
      { timeoutMs: 25, totalTimeoutMs: 40 },
    );
    expect(third).not.toHaveBeenCalled();
    expect(r.provider).toBe("workers-ai");
    expect(r.attempts.map((a) => a.provider)).toEqual(["gemini", "groq", "openrouter"]);
    expect(r.attempts[2].error).toMatch(/skipped/);
  });

  it("waits up to 20 seconds for the last provider, but only 10 for the others", async () => {
    vi.useFakeTimers();
    try {
      const slow = (name: string): Provider => ({ name, complete: () => new Promise((r) => setTimeout(() => r(`hello from ${name}`), 15_000)) });
      const result = route(msgs, [slow("gemini"), slow("workers-ai")]);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(await result).toMatchObject({ provider: "workers-ai", attempts: [{ provider: "gemini", error: "timeout after 10000 ms" }] });
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives the last provider a full timeoutMs even when the budget is gone", async () => {
    // Answers after 30 ms: longer than the 40 ms budget leaves after gemini's 40 ms
    // timeout, but within its own 50 ms per-attempt timeout.
    const slowLast: Provider = {
      name: "workers-ai",
      complete: () => new Promise((resolve) => setTimeout(() => resolve("made it"), 30)),
    };
    const r = await route(msgs, [hanging("gemini"), slowLast], { timeoutMs: 50, totalTimeoutMs: 40 });
    expect(r.provider).toBe("workers-ai");
    expect(r.text).toBe("made it");
  });

  it("throws AllProvidersFailed if the last provider also times out", async () => {
    const err = await route(msgs, [hanging("gemini"), hanging("workers-ai")], {
      timeoutMs: 20,
      totalTimeoutMs: 20,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(AllProvidersFailed);
    expect(err.attempts.map((a: { provider: string }) => a.provider)).toEqual(["gemini", "workers-ai"]);
  });
});

describe("openAICompatible", () => {
  it("parses a chat completion and sends the key, model, and extra headers", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const fetchFn = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ choices: [{ message: { content: " vanakkam " } }] }));
    }) as unknown as typeof fetch;
    const p = openAICompatible({
      name: "groq",
      url: "https://x/chat",
      apiKey: "k1",
      model: "m1",
      extraHeaders: { "X-Title": "Family Agent" },
      fetchFn,
    });
    expect(await p.complete(msgs, new AbortController().signal)).toBe("vanakkam");
    expect((seen!.init.headers as Record<string, string>).Authorization).toBe("Bearer k1");
    expect((seen!.init.headers as Record<string, string>)["X-Title"]).toBe("Family Agent");
    expect(JSON.parse(seen!.init.body as string).model).toBe("m1");
  });

  it("turns an HTTP error into a ProviderError with the status", async () => {
    const fetchFn = (async () => new Response("rate limited", { status: 429 })) as unknown as typeof fetch;
    const p = openAICompatible({ name: "groq", url: "https://x", apiKey: "k", model: "m", fetchFn });
    const err = await p.complete(msgs, new AbortController().signal).catch((e) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.status).toBe(429);
  });

  it("throws ProviderError on whitespace or non-string content", async () => {
    const whitespaceFetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: "   " } }] }))) as unknown as typeof fetch;
    const arrayFetch = (async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: [{ type: "text" }] } }] }))) as unknown as typeof fetch;

    const p1 = openAICompatible({ name: "groq", url: "https://x", apiKey: "k", model: "m", fetchFn: whitespaceFetch });
    const p2 = openAICompatible({ name: "groq", url: "https://x", apiKey: "k", model: "m", fetchFn: arrayFetch });
    await expect(p1.complete(msgs, new AbortController().signal)).rejects.toBeInstanceOf(ProviderError);
    await expect(p2.complete(msgs, new AbortController().signal)).rejects.toBeInstanceOf(ProviderError);
  });
});

describe("workersAI", () => {
  it("reads either response or choices content", async () => {
    const ai1 = { run: vi.fn(async () => ({ response: " ok " })) } as unknown as Ai;
    const ai2 = { run: vi.fn(async () => ({ choices: [{ message: { content: " from choices " } }] })) } as unknown as Ai;
    expect(await workersAI(ai1, "m").complete(msgs, new AbortController().signal)).toBe("ok");
    expect(await workersAI(ai2, "m").complete(msgs, new AbortController().signal)).toBe("from choices");
  });

  it("rejects empty or non-object outputs with ProviderError", async () => {
    const aiNull = { run: vi.fn(async () => null) } as unknown as Ai;
    const aiBad = { run: vi.fn(async () => ({ response: 123 })) } as unknown as Ai;
    await expect(workersAI(aiNull, "m").complete(msgs, new AbortController().signal)).rejects.toBeInstanceOf(ProviderError);
    await expect(workersAI(aiBad, "m").complete(msgs, new AbortController().signal)).rejects.toBeInstanceOf(ProviderError);
  });

  it("rejects immediately without calling run when signal is already aborted", async () => {
    const run = vi.fn(async () => ({ response: "ok" }));
    const controller = new AbortController();
    controller.abort();
    await expect(workersAI({ run } as unknown as Ai, "m").complete(msgs, controller.signal)).rejects.toBeInstanceOf(ProviderError);
    expect(run).not.toHaveBeenCalled();
  });
});

describe("providersFromEnv", () => {
  const baseEnv = {
    DB: {} as D1Database,
    ALLOWED_ORIGIN: "https://family-agent.pages.dev",
    DAILY_LIMIT: "50",
    GEMINI_MODEL: "g-model",
    GROQ_MODEL: "q-model",
    OPENROUTER_MODEL: "or-model",
    WORKERS_AI_MODEL: "wai-model",
  } satisfies Env;

  it("preserves failover order and skips blank keys or models", () => {
    const providers = providersFromEnv({
      ...baseEnv,
      GEMINI_API_KEY: "   ",
      GROQ_API_KEY: "kq",
      OPENROUTER_API_KEY: "kor",
      OPENROUTER_MODEL: " ",
      AI: { run: vi.fn() } as unknown as Ai,
    });
    expect(providers.map((p) => p.name)).toEqual(["groq", "workers-ai"]);
  });
});

it("tries Groq first, then Gemini, OpenRouter and Workers AI", () => {
  const env = {
    GEMINI_API_KEY: "a", GROQ_API_KEY: "b", OPENROUTER_API_KEY: "c", AI: {},
    GEMINI_MODEL: "m", GROQ_MODEL: "m", OPENROUTER_MODEL: "m", WORKERS_AI_MODEL: "m",
  } as unknown as Env;
  expect(providersFromEnv(env).map((p) => p.name)).toEqual(["groq", "gemini", "openrouter", "workers-ai"]);
});
