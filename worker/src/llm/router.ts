import type { ChatMessage, Provider } from "./types";

export interface Attempt {
  provider: string;
  error: string;
}

export interface RouteResult {
  text: string;
  provider: string;
  attempts: Attempt[]; // failures before the one that answered
}

export class AllProvidersFailed extends Error {
  constructor(public attempts: Attempt[]) {
    super("all providers failed: " + attempts.map((a) => `${a.provider} (${a.error})`).join("; "));
  }
}

/**
 * Tries each provider in order. Any failure (429, 5xx, bad key, timeout, network
 * error, empty reply) moves on to the next one.
 *
 * `totalTimeoutMs` caps the time spent on every provider except the last one.
 * The last provider (Workers AI, the always-on fallback) always gets a full
 * `lastTimeoutMs` try, which is longer because nothing is left after it, so slow upstream providers can never starve it. Providers
 * skipped because the budget ran out are recorded in `attempts`.
 */
export async function route(
  messages: ChatMessage[],
  providers: Provider[],
  opts: { timeoutMs?: number; totalTimeoutMs?: number; lastTimeoutMs?: number } = {},
): Promise<RouteResult> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const lastTimeoutMs = opts.lastTimeoutMs ?? opts.timeoutMs ?? 20_000;
  const totalTimeoutMs = opts.totalTimeoutMs ?? Math.max(timeoutMs, 25_000);
  const deadline = Date.now() + totalTimeoutMs;
  const attempts: Attempt[] = [];
  for (const [i, p] of providers.entries()) {
    const isLast = i === providers.length - 1;
    const remainingMs = deadline - Date.now();
    if (!isLast && remainingMs <= 0) {
      attempts.push({ provider: p.name, error: "skipped: time budget used up" });
      continue;
    }
    const attemptTimeoutMs = isLast ? lastTimeoutMs : Math.min(timeoutMs, remainingMs);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
    try {
      const timedOut = new Promise<never>((_, reject) =>
        controller.signal.addEventListener(
          "abort",
          () => reject(new Error(`timeout after ${attemptTimeoutMs} ms`)),
          { once: true },
        ),
      );
      const text = await Promise.race([p.complete(messages, controller.signal), timedOut]);
      return { text, provider: p.name, attempts };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      attempts.push({ provider: p.name, error: msg.slice(0, 200) });
      console.warn(`llm: ${p.name} failed: ${msg}`);
    } finally {
      clearTimeout(timer);
    }
  }
  throw new AllProvidersFailed(attempts);
}
