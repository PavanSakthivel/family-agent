import type { User } from "../auth";
import { AllProvidersFailed, route } from "../llm/router";
import type { ChatMessage, Provider } from "../llm/types";
import { confirm, type Lang } from "./confirm";
import { historyToMessages, loadHistory, saveMessage } from "./history";
import { isTamil, prefilter } from "./prefilter";
import { languageRule, systemPrompt } from "./prompts";
import { getTool, runTool, type ToolResult } from "./tools";

/** LLM calls per chat message: act, read results, reply. Keeps one message from burning the quota. */
const MAX_ROUNDS = 3;
const MAX_CALLS_PER_ROUND = 10;

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
}

export interface Action extends ToolCall {
  result: ToolResult;
}

export interface AgentResult {
  reply: string;
  /** Who wrote the reply: an LLM provider, "prefilter", or null when the reply was built after the LLM failed. */
  provider: string | null;
  failedProviders: string[];
  actions: Action[];
}

/**
 * Reads the model's JSON answer. Accepts code fences and text around the object.
 * Returns null when there is no JSON object, so the raw text can be used as the reply.
 */
export function parseAgentOutput(text: string): { calls: ToolCall[]; reply: string | null } | null {
  const t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  let obj: unknown;
  try {
    obj = JSON.parse(t);
  } catch {
    const start = t.indexOf("{");
    const end = t.lastIndexOf("}");
    if (start < 0 || end <= start) return null;
    try {
      obj = JSON.parse(t.slice(start, end + 1));
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  const rawCalls = Array.isArray(o.calls) ? o.calls : Array.isArray(o.tool_calls) ? o.tool_calls : typeof o.name === "string" ? [o] : [];
  const calls: ToolCall[] = [];
  for (const c of rawCalls) {
    if (!c || typeof c !== "object") continue;
    const cc = c as Record<string, unknown>;
    const name = typeof cc.name === "string" ? cc.name : typeof cc.tool === "string" ? cc.tool : null;
    if (!name) continue;
    const rawArgs = cc.args ?? cc.arguments ?? {};
    let args: unknown = rawArgs;
    if (typeof rawArgs === "string") {
      try {
        args = JSON.parse(rawArgs);
      } catch {
        args = {};
      }
    }
    calls.push({ name, args: args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {} });
  }
  const reply = typeof o.reply === "string" && o.reply.trim() ? o.reply.trim() : null;
  if (calls.length === 0 && reply === null) return null;
  return { calls, reply };
}

export function replyLanguage(message: string): Lang {
  return isTamil(message) ? "ta" : "en";
}

export async function runAgent(opts: {
  db: D1Database;
  user: User;
  message: string;
  providers: Provider[];
  now: number;
  source?: string | null;
  routeOpts?: Parameters<typeof route>[2];
}): Promise<AgentResult> {
  const { db, user, message, now } = opts;
  const source = opts.source ?? null;
  const ctx = { db, user, now, message };
  const lang = replyLanguage(message);
  const toolLogs: { actions: Action[]; provider: string | null }[] = [];

  // The whole turn is saved at the end, in one transaction: a turn the LLM never answered leaves no
  // user row without a reply, so history always alternates and starts with the person.
  const finish = async (reply: string, provider: string | null, failedProviders: string[], actions: Action[]): Promise<AgentResult> => {
    const save = (role: "user" | "assistant" | "tool", content: string, by: string | null) =>
      saveMessage(db, { userId: user.id, role, content, provider: by, source, now });
    try {
      await db.batch([
        save("user", message, null),
        ...toolLogs.map((l) => save("tool", JSON.stringify(l.actions), l.provider)),
        save("assistant", reply, provider),
      ]);
    } catch (err) {
      // The tools may already have saved something, so the person must still get the reply (a retry would duplicate it).
      console.error("saving chat history failed:", err);
    }
    return { reply, provider, failedProviders, actions };
  };

  // ---- fast path: no LLM
  const hit = prefilter(message);
  if (hit) {
    const result = await runTool(hit.tool, hit.args, ctx);
    // "bought a new car" also looks like a tick. If nothing on the list matched, nothing changed: let the LLM read it.
    const missedTick = hit.tool === "tick_item" && result.ok && !(result.ticked as string[]).length && !(result.ambiguous as unknown[]).length;
    if (!missedTick) {
      const actions: Action[] = [{ name: hit.tool, args: hit.args, result }];
      toolLogs.push({ actions, provider: "prefilter" });
      return finish(confirm(hit.tool, result, lang), "prefilter", [], actions);
    }
  }

  // ---- agent loop
  const history = await loadHistory(db, user.id);
  const family = (await db.prepare("SELECT name FROM users ORDER BY id").all<{ name: string }>()).results.map((r) => r.name);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(user, now, family, message) },
    ...historyToMessages(history),
    { role: "user", content: message },
  ];
  const actions: Action[] = [];
  const failedProviders: string[] = [];
  let reply: string | null = null;
  let provider: string | null = null;

  for (let round = 0; round < MAX_ROUNDS && reply === null; round++) {
    let text: string;
    try {
      const res = await route(messages, opts.providers, opts.routeOpts);
      failedProviders.push(...res.attempts.map((a) => a.provider));
      text = res.text;
      provider = res.provider;
    } catch (err) {
      if (!(err instanceof AllProvidersFailed) || actions.length === 0) throw err;
      // Something was already saved: say so plainly instead of failing the whole message.
      failedProviders.push(...err.attempts.map((a) => a.provider));
      provider = null;
      break;
    }

    const parsed = parseAgentOutput(text);
    if (!parsed) {
      reply = text;
      break;
    }
    if (parsed.calls.length === 0) {
      reply = parsed.reply;
      break;
    }
    // Out of rounds: these calls won't run, so a reply that confirms them would be false.
    if (round === MAX_ROUNDS - 1) break;

    const calls = parsed.calls.slice(0, MAX_CALLS_PER_ROUND);
    const skipped = parsed.calls.length - calls.length;

    const roundActions: Action[] = [];
    for (const call of calls) {
      roundActions.push({ ...call, result: await runTool(call.name, call.args, ctx) });
    }
    actions.push(...roundActions);
    toolLogs.push({ actions: roundActions, provider });

    // Saves that all fully worked can use the reply the model wrote alongside them: one LLM call, not two.
    // needs_followup means ok, but not all of it happened (not found, ambiguous, already there).
    const allWritesOk = roundActions.every(
      (a) => a.result.ok && !a.result.needs_followup && getTool(a.name)?.kind === "write",
    );
    if (parsed.reply && allWritesOk && skipped === 0) {
      reply = parsed.reply;
      break;
    }
    messages.push(
      { role: "assistant", content: JSON.stringify({ calls }) },
      {
        role: "user",
        content: `TOOL_RESULTS ${JSON.stringify(roundActions.map((a) => ({ name: a.name, result: a.result })))}${skipped ? `\n${skipped} more calls were NOT run (limit ${MAX_CALLS_PER_ROUND} at a time).` : ""}\nDo not repeat calls that returned ok:true. Now answer the person with {"reply": "..."}. ${languageRule(message)}`,
      },
    );
  }

  if (reply === null) {
    reply = actions.length
      ? actions.map((a) => confirm(a.name, a.result, lang)).join("\n")
      : lang === "ta"
        ? "மன்னிக்கவும், புரியவில்லை. மீண்டும் சொல்லுங்கள்."
        : "Sorry, I didn't catch that. Could you say it again?";
  }
  return finish(reply, provider, failedProviders, actions);
}
