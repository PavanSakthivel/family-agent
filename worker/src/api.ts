// What the app's screens read and tap directly, without the LLM. Chat and push have their own routes in index.ts.
import type { User } from "./auth";
import { addItem, LISTS } from "./agent/tools/lists";
import { cancelReminder, pendingReminders } from "./agent/tools/reminders";

/** Messages shown when the app opens. Older ones stay in the database until the 30-day cleanup. */
const HISTORY_MESSAGES = 50;
/** As many as addItem takes. The app sends a longer paste in parts. */
const MAX_ADD = 20;
/** How long a delivered reminder for someone else stays on the Reminders tab. */
const RECENT_DAYS = 3;
const MAX_REMINDERS = 100;
/** Open items, both lists together. Over this, the oldest are left out, so what was just added always shows. */
const MAX_ITEMS = 500;

export interface ApiResult {
  status: number;
  body: unknown;
}

export const isAppPath = (path: string): boolean => /^\/api\/(?:me|history|lists|reminders)(?:\/|$)/.test(path);

const ok = (body: unknown): ApiResult => ({ status: 200, body });
const error = (status: number, message: string): ApiResult => ({ status, body: { error: message } });

/** Null when there is no such route. `body` is the parsed JSON of a POST, or null. */
export async function appRoute(method: string, path: string, body: any, user: User, db: D1Database, now: number): Promise<ApiResult | null> {
  const ctx = { db, user, now };

  if (method === "GET") {
    switch (path) {
      case "/api/me":
        return ok({ name: user.name, lang: user.lang });

      case "/api/history": {
        // Only this person's rows: chat is private, also inside the family.
        const rows = await db
          .prepare(
            `SELECT id, role, content AS text, created_at AS at FROM chat_messages
             WHERE user_id = ?1 AND role != 'tool' ORDER BY id DESC LIMIT ${HISTORY_MESSAGES}`,
          )
          .bind(user.id)
          .all();
        return ok({ messages: rows.results.reverse() });
      }

      case "/api/lists": {
        const rows = await db
          .prepare(`SELECT id, list, text FROM list_items WHERE done = 0 ORDER BY id DESC LIMIT ${MAX_ITEMS}`)
          .all<{ id: number; list: string; text: string }>();
        rows.results.reverse();
        return ok({
          lists: Object.fromEntries(LISTS.map((l) => [l, rows.results.filter((r) => r.list === l).map(({ id, text }) => ({ id, text }))])),
        });
      }

      case "/api/reminders": {
        const rows = await pendingReminders(db, user.id, "both", MAX_REMINDERS);
        // What happened to the ones set for someone else (docs/SCHEMA.md): the person who set them gets no push.
        const gone = await db
          .prepare(
            `SELECT r.id, r.text, r.due_at, r.status, u.name AS "for" FROM reminders r JOIN users u ON u.id = r.recipient_id
             WHERE r.created_by = ?1 AND r.recipient_id != ?1 AND r.status IN ('sent', 'failed') AND r.due_at >= ?2
             ORDER BY r.due_at DESC, r.id DESC LIMIT 20`,
          )
          .bind(user.id, now - RECENT_DAYS * 86400)
          .all();
        return ok({
          recent: gone.results,
          reminders: rows.map((r) => ({
            id: r.id,
            text: r.text,
            due_at: r.due_at,
            for: r.recipient_id === user.id ? null : r.for_name, // null: the person asking
            from: r.created_by === user.id ? null : r.by_name,
            repeat: r.repeat_unit ? { unit: r.repeat_unit, every: r.repeat_every } : null,
          })),
        });
      }
    }
    return null;
  }

  if (method === "POST") {
    if (path === "/api/lists/items") {
      if (!LISTS.includes(body?.list)) return error(400, `list must be one of ${LISTS.join(", ")}`);
      if (body.items?.length > MAX_ADD) return error(400, `at most ${MAX_ADD} items at a time`); // addItem would drop the rest silently
      const result = await addItem.run({ list: body.list, items: body.items }, ctx);
      return result.ok ? ok({ added: result.added, already_on_list: result.already_on_list }) : error(400, String(result.error));
    }

    const item = /^\/api\/lists\/items\/(\d{1,15})$/.exec(path);
    if (item) {
      if (typeof body?.done !== "boolean") return error(400, "done must be true or false");
      const row = await db
        .prepare("UPDATE list_items SET done = ?1 WHERE id = ?2 RETURNING id")
        .bind(body.done ? 1 : 0, Number(item[1]))
        .first();
      return row ? ok({ ok: true }) : error(404, "no such item");
    }

    const reminder = /^\/api\/reminders\/(\d{1,15})\/cancel$/.exec(path);
    if (reminder) {
      const result = await cancelReminder.run({ id: Number(reminder[1]) }, ctx);
      return result.ok ? ok({ ok: true }) : error(404, String(result.error));
    }
  }
  return null;
}
