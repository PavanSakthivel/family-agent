import type { Env } from "../env";
import { type ChatMessage, type Provider, ProviderError } from "./types";

type FetchFn = typeof fetch;

/** Any OpenAI-compatible /chat/completions endpoint (Gemini, Groq and OpenRouter all offer one). */
export function openAICompatible(opts: {
  name: string;
  url: string;
  apiKey: string;
  model: string;
  extraHeaders?: Record<string, string>;
  fetchFn?: FetchFn;
}): Provider {
  const doFetch = opts.fetchFn ?? fetch;
  return {
    name: opts.name,
    async complete(messages: ChatMessage[], signal: AbortSignal) {
      const res = await doFetch(opts.url, {
        method: "POST",
        signal,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${opts.apiKey}`,
          ...opts.extraHeaders,
        },
        body: JSON.stringify({ model: opts.model, messages, temperature: 0.3 }),
      });
      if (!res.ok) {
        const body = (await res.text()).slice(0, 300);
        throw new ProviderError(opts.name, res.status, `HTTP ${res.status}: ${body}`);
      }
      const data = (await res.json()) as { choices?: { message?: { content?: unknown } }[] } | null;
      const raw = data?.choices?.[0]?.message?.content;
      const text = typeof raw === "string" ? raw.trim() : "";
      if (!text) throw new ProviderError(opts.name, res.status, "empty reply");
      return text;
    },
  };
}

/** Cloudflare Workers AI binding: no key, free daily neuron allowance. */
export function workersAI(ai: Ai, model: string): Provider {
  return {
    name: "workers-ai",
    async complete(messages: ChatMessage[], signal: AbortSignal) {
      if (signal.aborted) throw new ProviderError("workers-ai", null, "timeout");
      const run = (ai as unknown as { run(m: string, i: unknown): Promise<unknown> }).run(model, {
        messages,
      });
      const aborted = new Promise<never>((_, reject) =>
        signal.addEventListener(
          "abort",
          () => reject(new ProviderError("workers-ai", null, "timeout")),
          { once: true },
        ),
      );
      const out = await Promise.race([run, aborted]);
      let raw: unknown;
      if (out && typeof out === "object") {
        const obj = out as { response?: unknown; choices?: { message?: { content?: unknown } }[] };
        raw = typeof obj.response === "string" ? obj.response : obj.choices?.[0]?.message?.content;
      }
      const text = typeof raw === "string" ? raw.trim() : "";
      if (!text) throw new ProviderError("workers-ai", null, "empty reply");
      return text;
    },
  };
}

/**
 * Groq goes first because it answers in about a second; Gemini takes over when Groq's free limit is hit.
 * Builds the failover order from whichever keys are set. A missing key skips that provider.
 */
export function providersFromEnv(env: Env, fetchFn?: FetchFn): Provider[] {
  const list: Provider[] = [];
  const groqKey = env.GROQ_API_KEY?.trim();
  const groqModel = env.GROQ_MODEL?.trim();
  if (groqKey && groqModel) {
    list.push(
      openAICompatible({
        name: "groq",
        url: "https://api.groq.com/openai/v1/chat/completions",
        apiKey: groqKey,
        model: groqModel,
        fetchFn,
      }),
    );
  }
  const geminiKey = env.GEMINI_API_KEY?.trim();
  const geminiModel = env.GEMINI_MODEL?.trim();
  if (geminiKey && geminiModel) {
    list.push(
      openAICompatible({
        name: "gemini",
        url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        apiKey: geminiKey,
        model: geminiModel,
        fetchFn,
      }),
    );
  }
  const openRouterKey = env.OPENROUTER_API_KEY?.trim();
  const openRouterModel = env.OPENROUTER_MODEL?.trim();
  if (openRouterKey && openRouterModel) {
    list.push(
      openAICompatible({
        name: "openrouter",
        url: "https://openrouter.ai/api/v1/chat/completions",
        apiKey: openRouterKey,
        model: openRouterModel,
        extraHeaders: { "X-Title": "Family Agent" },
        fetchFn,
      }),
    );
  }
  const workersAiModel = env.WORKERS_AI_MODEL?.trim();
  if (env.AI && workersAiModel) list.push(workersAI(env.AI, workersAiModel));
  return list;
}
