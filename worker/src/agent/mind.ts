import { IST_OFFSET_SECONDS } from "../util/time";

const MAX_REMINDERS = 6;
const MAX_ITEMS = 12;

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "today 6:00 PM", "tomorrow 8:00 AM", "Monday 21 Dec 9:00 AM": models get "today" wrong when they must work it out. */
export function sayWhen(dueAt: number, now: number): string {
  const day = (t: number) => Math.floor((t + IST_OFFSET_SECONDS) / 86400);
  const d = new Date((dueAt + IST_OFFSET_SECONDS) * 1000);
  const h = d.getUTCHours();
  const time = `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  const away = day(dueAt) - day(now);
  const date = away === 0 ? "today" : away === 1 ? "tomorrow" : `${DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return dueAt < now ? `${date} ${time} (already past)` : `${date} ${time}`;
}

/**
 * What the assistant keeps in mind while chatting: this person's next reminders and the open shared lists.
 * Short on purpose, because every LLM call carries it. Only reminders for, or set by, this person.
 */
export async function onMyMind(db: D1Database, userId: number, now: number): Promise<string> {
  const [reminders, items] = await db.batch<Record<string, any>>([
    db
      .prepare(
        `SELECT r.id, r.text, r.due_at, r.recipient_id, u.name AS for_name, COUNT(*) OVER () AS total
         FROM reminders r JOIN users u ON u.id = r.recipient_id
         WHERE r.status = 'pending' AND (r.recipient_id = ?1 OR r.created_by = ?1)
         ORDER BY r.due_at LIMIT ${MAX_REMINDERS}`,
      )
      .bind(userId),
    db.prepare("SELECT list, text FROM list_items WHERE done = 0 ORDER BY id DESC LIMIT 60"),
  ]);
  const more = (total: number, shown: number) => (total > shown ? ` (and ${total - shown} more)` : "");
  const rs = reminders.results;
  const lines = [
    rs.length
      ? `- Upcoming reminders${more(rs[0].total, rs.length)}: ${rs
          .map((r) => `[id ${r.id}] ${r.text}, ${sayWhen(r.due_at, now)}${r.recipient_id === userId ? "" : ` (for ${r.for_name})`}`)
          .join("; ")}`
      : "- Upcoming reminders: none",
  ];
  for (const list of ["groceries", "chores"]) {
    const open = items.results.filter((i) => i.list === list).map((i) => i.text as string);
    lines.push(`- Open ${list}${more(open.length, MAX_ITEMS)}: ${open.slice(0, MAX_ITEMS).join(", ") || "none"}`);
  }
  return lines.join("\n");
}
