import type { User } from "../auth";
import { AllProvidersFailed, route } from "../llm/router";
import type { ChatMessage, Provider } from "../llm/types";
import { confirm, type Lang } from "./confirm";
import { historyToMessages, loadHistory, saveMessage } from "./history";
import { isTamil, prefilter } from "./prefilter";
import { onMyMind } from "./mind";
import { describeFamily, loadFamily } from "./people";
import { languageRule, systemPrompt } from "./prompts";
import { needsTamilScript, type Speech, speechFor, toTamilScript } from "./speech";
import { speakable, spokenWord } from "./spoken-words";
import { isEnglish, isTanglish } from "./tanglish";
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
  /** Only for voice messages: what to say out loud. */
  speech?: Speech;
}

/** The top-level {...} pieces of a text, ignoring braces inside strings. */
function jsonObjects(text: string): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let depth = 0;
  let start = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"' && depth > 0) inString = true;
    else if (c === "{") {
      if (depth++ === 0) start = i;
    } else if (c === "}" && depth > 0 && --depth === 0) {
      try {
        out.push(JSON.parse(text.slice(start, i + 1)));
      } catch {
        // not JSON: skip this piece
      }
    }
  }
  return out;
}

/**
 * Reads the model's JSON answer. Accepts code fences and text around the object, and several objects in a
 * row: Groq sometimes sends {"calls"} and {"reply"} separately, which are joined here.
 * Returns null when there is no usable JSON object, so plain text can be used as the reply.
 */
export function parseAgentOutput(text: string): { calls: ToolCall[]; reply: string | null; speech?: string } | null {
  const calls: ToolCall[] = [];
  let reply: string | null = null;
  let speech: string | undefined;
  for (const o of jsonObjects(text)) {
    const part = readObject(o);
    calls.push(...part.calls);
    reply = part.reply ?? reply;
    speech = part.speech ?? speech;
  }
  return calls.length === 0 && reply === null ? null : { calls, reply, ...(speech ? { speech } : {}) };
}

function readObject(o: Record<string, unknown>): { calls: ToolCall[]; reply: string | null; speech?: string } {
  const rawCalls = Array.isArray(o.calls) ? o.calls : Array.isArray(o.tool_calls) ? o.tool_calls : typeof o.name === "string" ? [o] : [];
  const calls: ToolCall[] = [];
  for (const c of rawCalls) {
    if (!c || typeof c !== "object") continue;
    const cc = c as Record<string, unknown>;
    const name = typeof cc.name === "string" ? cc.name : typeof cc.tool === "string" ? cc.tool : null;
    if (!name) continue;
    // Gemini sometimes puts the arguments beside the name: {"name": "tick_item", "items": ["milk"]}.
    const { name: _name, tool: _tool, args: _args, arguments: _arguments, reply: _reply, speech: _speech, ...beside } = cc;
    const rawArgs = cc.args ?? cc.arguments ?? beside;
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
  const speech = typeof o.speech === "string" && o.speech.trim() ? { speech: o.speech.trim() } : {};
  return { calls, reply, ...speech };
}

/** The result with item names and the category in Tamil script, for speech. Reminder texts are left alone. */
function spokenResult(a: Action): ToolResult {
  if (!a.result.ok) return a.result;
  const out: Record<string, unknown> & { ok: true } = { ...a.result };
  for (const key of ["added", "already_on_list", "ticked", "not_found", "items", "category"]) {
    if (key in out) out[key] = speakable(out[key]);
  }
  return out;
}

export function replyLanguage(message: string): Lang {
  return isTamil(message) ? "ta" : isTanglish(message) ? "tanglish" : "en";
}

/** The spoken version is a nicety, and a phone Shortcut gives up after a while: 9 seconds at most. */
const SPEECH_TIMEOUTS = { timeoutMs: 4_000, totalTimeoutMs: 5_000, lastTimeoutMs: 4_000 };

const OWN_WORDING = new Set(["add_item", "tick_item", "add_expense"]);

/** Answers like "pm", "7" or "ok" have no language of their own. */
const SHORT_ANSWER = /^(?:\d{1,2}(?:[:.]\d{2})?|[ap]\.?m\.?|yes|no|ok|okay|[\s.,!?])+$/i;

/** The message that decides the reply language: the latest one, or for "pm" the one it follows. */
export function languageSource(message: string, earlier: string[]): string {
  if (!SHORT_ANSWER.test(message)) return message;
  return earlier.filter((m) => !SHORT_ANSWER.test(m)).at(-1) ?? message;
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
  let lang = replyLanguage(message);
  const voice = source === "voice";
  const toolLogs: { actions: Action[]; provider: string | null }[] = [];

  // The whole turn is saved at the end, in one transaction: a turn the LLM never answered leaves no
  // user row without a reply, so history always alternates and starts with the person.
  const finish = async (reply: string, provider: string | null, failedProviders: string[], actions: Action[], spoken: string | null): Promise<AgentResult> => {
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
    // An English question with an English reply is spoken in English, even if the model added a Tamil version.
    if (isEnglish(message) && !isTanglish(reply)) spoken = null;
    if (voice && needsTamilScript(reply, spoken)) {
      try {
        const { text } = await route(toTamilScript(reply), opts.providers, { ...opts.routeOpts, ...SPEECH_TIMEOUTS });
        if (isTamil(text) && !/[{}]/.test(text)) spoken = text.trim();
      } catch {
        // Everything is saved already: an imperfect voice is better than an error.
      }
    }
    return { reply, provider, failedProviders, actions, ...(voice ? { speech: speechFor(reply, spoken) } : {}) };
  };
  /** The Tamil-script version of confirmations we wrote ourselves in Tanglish. */
  const spokenConfirm = (done: Action[]) =>
    lang === "tanglish" ? done.map((a) => confirm(a.name, spokenResult(a), "ta")).join("\n") : null;

  // ---- fast path: no LLM
  const hit = prefilter(message);
  // For a spoken Tanglish reply we must know how to say every item; if not, the LLM writes the spoken version.
  const canSay = (items: unknown) => !voice || lang !== "tanglish" || !Array.isArray(items) || items.every((i) => spokenWord(String(i)) !== null);
  if (hit && canSay(hit.args.items)) {
    const result = await runTool(hit.tool, hit.args, ctx);
    // "bought a new car" also looks like a tick. If nothing on the list matched, nothing changed: let the LLM read it.
    const missedTick = hit.tool === "tick_item" && result.ok && !(result.ticked as string[]).length && !(result.ambiguous as unknown[]).length;
    const unsayableList = hit.tool === "show_list" && result.ok && !canSay(result.items);
    if (!missedTick && !unsayableList) {
      const actions: Action[] = [{ name: hit.tool, args: hit.args, result }];
      toolLogs.push({ actions, provider: "prefilter" });
      return finish(confirm(hit.tool, result, lang), "prefilter", [], actions, spokenConfirm(actions));
    }
  }

  // ---- agent loop
  const history = await loadHistory(db, user.id);
  const langFrom = languageSource(message, history.filter((r) => r.role === "user").map((r) => r.content));
  lang = replyLanguage(langFrom);
  const family = describeFamily(await loadFamily(db), user);
  const mind = await onMyMind(db, user.id, now, message);
  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(user, now, family, mind, langFrom, voice) },
    ...historyToMessages(history),
    { role: "user", content: message },
  ];
  const actions: Action[] = [];
  const failedProviders: string[] = [];
  let reply: string | null = null;
  let spoken: string | null = null;
  let provider: string | null = null;
  let plainText: string | null = null; // an answer that wasn't JSON, kept in case asking again doesn't help
  let askedAgain = false;

  for (let round = 0; round < MAX_ROUNDS && reply === null; round++) {
    let text: string;
    try {
      const res = await route(messages, opts.providers, opts.routeOpts);
      failedProviders.push(...res.attempts.map((a) => a.provider));
      text = res.text;
      provider = res.provider;
    } catch (err) {
      if (!(err instanceof AllProvidersFailed) || (actions.length === 0 && !askedAgain)) throw err;
      // Something was already saved or answered: use that instead of failing the whole message.
      failedProviders.push(...err.attempts.map((a) => a.provider));
      if (actions.length > 0) provider = null;
      else reply = plainText;
      break;
    }

    const parsed = parseAgentOutput(text);
    if (!parsed) {
      // Not JSON: the model ignored the format, so it may be garbage or claim something it never did. Ask once more.
      // If that fails too, plain text is a fine reply; broken JSON is not something to show a person.
      const usable = /^\s*(?:```|[{[])/.test(text) ? null : text;
      if (!askedAgain) {
        askedAgain = true;
        plainText = usable;
        messages.push(
          { role: "assistant", content: text },
          { role: "user", content: 'That was not a JSON object, so nothing was done. Answer my last message again with exactly one JSON object: {"calls": [...], "reply": "..."}.' },
        );
        round--; // the failed answer doesn't use up a round
        continue;
      }
      reply = usable ?? plainText;
      break;
    }
    if (parsed.calls.length === 0) {
      reply = parsed.reply;
      spoken = parsed.speech ?? null;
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
    // Models mix up small Tanglish endings: "paal vanganum" (need to buy) got "paal vaangiten" (I bought it) as the
    // reply. For lists and expenses the app's own wording is always right, so use that.
    const ownWording =
      lang === "tanglish" &&
      allWritesOk &&
      skipped === 0 &&
      actions.length === roundActions.length &&
      roundActions.every((a) => OWN_WORDING.has(a.name) && a.result.ok && canSay(a.result.added) && canSay(a.result.ticked));
    // An empty reminder list also needs no model: one answered "Neenga set pannirukka reminder illa, inga".
    const only = roundActions[0];
    const noReminders =
      lang === "tanglish" && actions.length === 1 && only?.name === "list_reminders" && only.result.ok &&
      Array.isArray(only.result.reminders) && only.result.reminders.length === 0;
    // Models say "I've let everyone know" after sharing a fact, but nobody gets a message.
    const sharedFact = actions.length === 1 && only?.name === "remember" && only.result.ok && only.result.shared === true;
    if (ownWording || noReminders || sharedFact) {
      reply = roundActions.map((a) => confirm(a.name, a.result, lang)).join("\n");
      spoken = spokenConfirm(roundActions);
      break;
    }
    if (parsed.reply && allWritesOk && skipped === 0) {
      reply = parsed.reply;
      spoken = parsed.speech ?? null;
      break;
    }
    messages.push(
      { role: "assistant", content: JSON.stringify({ calls }) },
      {
        role: "user",
        content: `TOOL_RESULTS ${JSON.stringify(roundActions.map((a) => ({ name: a.name, result: a.result })))}${skipped ? `\n${skipped} more calls were NOT run (limit ${MAX_CALLS_PER_ROUND} at a time).` : ""}\nDo not repeat calls that returned ok:true. Now answer the person with {"reply": "..."${voice ? ', "speech": "..."' : ""}}. ${languageRule(langFrom)}${voice ? ' Add "speech" only for a Tanglish reply, in Tamil script.' : ""}`,
      },
    );
  }

  if (reply === null) {
    spoken = actions.length ? spokenConfirm(actions) : lang === "en" ? null : "மன்னிக்கவும், புரியல. இன்னொரு தடவை சொல்லுங்க.";
    reply = actions.length
      ? actions.map((a) => confirm(a.name, a.result, lang)).join("\n")
      : lang === "ta"
        ? "மன்னிக்கவும், புரியவில்லை. மீண்டும் சொல்லுங்கள்."
        : lang === "tanglish"
          ? "Sorry, puriyala. Innoru thadava sollunga."
          : "Sorry, I didn't catch that. Could you say it again?";
  }
  return finish(reply, provider, failedProviders, actions, spoken);
}
