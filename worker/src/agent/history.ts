import type { ChatMessage } from "../llm/types";

export const HISTORY_TURNS = 10;
const MAX_TOOL_CHARS = 1500;

export interface ChatRow {
  id: number;
  role: "user" | "assistant" | "tool";
  content: string;
}

/**
 * The last 10 user/assistant rows for this person, plus the tool rows in between,
 * oldest first. Chat history is private: only this user's rows.
 */
export async function loadHistory(db: D1Database, userId: number): Promise<ChatRow[]> {
  const rows = await db
    .prepare(
      `SELECT id, role, content FROM chat_messages
       WHERE user_id = ?1 AND id >= (
         SELECT COALESCE(MIN(id), 0) FROM (
           SELECT id FROM chat_messages WHERE user_id = ?1 AND role != 'tool' ORDER BY id DESC LIMIT ?2))
       ORDER BY id`,
    )
    .bind(userId, HISTORY_TURNS)
    .all<ChatRow>();
  return rows.results;
}

/**
 * Turns stored rows back into the same protocol the model speaks live:
 * assistant {"calls"} + user TOOL_RESULTS for tool rows, assistant {"reply"} for replies.
 * Always starts with the person's message: some chat templates reject assistant-first history.
 */
export function historyToMessages(rows: ChatRow[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  const firstUser = rows.findIndex((r) => r.role === "user");
  for (const r of firstUser < 0 ? [] : rows.slice(firstUser)) {
    if (r.role === "user") {
      out.push({ role: "user", content: r.content });
    } else if (r.role === "assistant") {
      out.push({ role: "assistant", content: JSON.stringify({ reply: r.content }) });
    } else {
      let log: { name: string; args: unknown; result: unknown }[];
      try {
        log = JSON.parse(r.content);
        if (!Array.isArray(log)) continue;
      } catch {
        continue;
      }
      out.push({ role: "assistant", content: JSON.stringify({ calls: log.map((c) => ({ name: c.name, args: c.args })) }) });
      out.push({ role: "user", content: `TOOL_RESULTS ${JSON.stringify(log.map((c) => ({ name: c.name, result: c.result })))}`.slice(0, MAX_TOOL_CHARS) });
    }
  }
  return out;
}

export function saveMessage(
  db: D1Database,
  row: { userId: number; role: ChatRow["role"]; content: string; provider: string | null; source: string | null; now: number },
): D1PreparedStatement {
  return db
    .prepare(
      "INSERT INTO chat_messages (user_id, role, content, provider, source, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )
    .bind(row.userId, row.role, row.content, row.provider, row.source, row.now);
}
