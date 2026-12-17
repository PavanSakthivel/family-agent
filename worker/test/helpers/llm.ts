import type { ChatMessage, Provider } from "../../src/llm/types";

/** A provider that answers with the scripted replies in order, and records what it was sent. */
export function scripted(replies: (string | Error)[], name = "fake"): Provider & { calls: ChatMessage[][] } {
  const calls: ChatMessage[][] = [];
  let i = 0;
  return {
    name,
    calls,
    async complete(messages) {
      calls.push(messages.map((m) => ({ ...m })));
      const r = replies[i++];
      if (r === undefined) throw new Error("no more scripted replies");
      if (r instanceof Error) throw r;
      return r;
    },
  };
}
