import { ampmUnclear } from "../../util/ampm";
import { istToUnix, unixToIst } from "../../util/time";
import { type Tool, type ToolContext, fail, int, str } from "./types";

interface Person {
  id: number;
  name: string;
}

const SELF_WORDS = new Set(["me", "myself", "i", "self", "நான்", "எனக்கு", "என்னை", "எனக்கே", "enaku", "enakku", "naan", "ennai"]);
const EVERYONE_WORDS = new Set(["everyone", "everybody", "all", "family", "எல்லாருக்கும்", "எல்லோருக்கும்", "அனைவருக்கும்", "ellarukum", "ellarukkum", "ellorukkum", "ellarum"]);
const UNITS = new Set(["day", "week", "month", "year"]);

/**
 * Resolves who a reminder is for against users.name. Takes one name or a list of names.
 * Returns the name that didn't match as a string, so the model can ask about it.
 */
export async function resolveRecipients(ctx: ToolContext, who: unknown): Promise<Person[] | string> {
  if (Array.isArray(who)) {
    if (who.length === 0) return "";
    const people = new Map<number, Person>();
    for (const w of who) {
      const found = typeof w === "string" && w.trim() ? await resolveRecipients(ctx, w) : JSON.stringify(w);
      if (typeof found === "string") return found;
      for (const p of found) people.set(p.id, p);
    }
    return [...people.values()];
  }
  if (who !== undefined && who !== null && typeof who !== "string") return JSON.stringify(who);
  const name = str(who, 60)?.toLowerCase();
  if (!name || SELF_WORDS.has(name)) return [{ id: ctx.user.id, name: ctx.user.name }];
  if (EVERYONE_WORDS.has(name)) {
    const all = await ctx.db.prepare("SELECT id, name FROM users ORDER BY id").all<Person>();
    return all.results;
  }
  const row = await ctx.db
    .prepare("SELECT id, name FROM users WHERE name = ?1 COLLATE NOCASE")
    .bind(name)
    .first<Person>();
  return row ? [row] : String(who);
}

// Words that may sit between the name and "call panna": "amma ku naalaiku 6 pm ku call panna". Only times, because
// another person there ("amma ku doctor ku call panna") makes it a reminder for Amma again.
const TIME_WORD =
  "(?:naa?lai\\w*|naa?lann?ik\\w*|inn?ai?k\\w*|tomorrow|today|tonight|(?:sun|mon|tues|wednes|thurs|fri|satur)day|\\d[\\d:.]*(?:[ap]m)?|[ap]\\.?m\\.?|mani\\w*|k?ku|kaa?lai\\w*|madh?i?ya\\w*|saa?ya\\w*|raa?thiri\\w*|night\\w*|morning|evening|oru)";

/**
 * "amma ku call panna remind pannu" means "remind me to call Amma", but models often read it as a reminder
 * for Amma ("-ku" is also how you say who it is for). True when the message has that name as the one to contact.
 */
export function isOneToContact(message: string | undefined, name: string): boolean {
  const n = name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return !!n && new RegExp(`\\b${n}\\s*(?:u?k?ku)?\\s+(?:${TIME_WORD}\\s+)*(?:call|phone|message|msg)\\s+pann(?:a|anum)\\b`, "i").test(message ?? "");
}

const KIN = ["amma", "appa", "paati", "patti", "thatha", "akka", "anna", "thambi", "thangachi"];

/** Someone the message has as "<name> ku", such as Amma in "amma ku marundhu saapida remind pannu", or null. */
function namedWithKu(message: string | undefined, names: string[]): string | null {
  const words = (message ?? "").toLowerCase().match(/[a-z]+/g) ?? [];
  const known = new Set([...KIN, ...names.map((n) => n.toLowerCase())]);
  for (const [i, w] of words.entries()) {
    if (known.has(w) && /^k?ku$/.test(words[i + 1] ?? "")) return w;
    const joined = w.replace(/u?k?ku$/, "");
    if (joined !== w && known.has(joined)) return joined;
  }
  return null;
}

async function familyNames(ctx: ToolContext): Promise<string[]> {
  const all = await ctx.db.prepare("SELECT name FROM users ORDER BY id").all<{ name: string }>();
  return all.results.map((r) => r.name);
}

interface ReminderRow {
  id: number;
  text: string;
  due_at: number;
  status: string;
  created_by: number;
  recipient_id: number;
  series_id: number | null;
}

/** A pending reminder the user may change: they set it or it is for them. */
async function ownPending(ctx: ToolContext, id: number): Promise<ReminderRow | null> {
  return ctx.db
    .prepare(
      `SELECT id, text, due_at, status, created_by, recipient_id, series_id FROM reminders
       WHERE id = ?1 AND status = 'pending' AND (created_by = ?2 OR recipient_id = ?2)`,
    )
    .bind(id, ctx.user.id)
    .first<ReminderRow>();
}

export const addReminder: Tool = {
  name: "add_reminder",
  kind: "write",
  doc:
    'add_reminder {"text": what to remind, "due_ist": "YYYY-MM-DD HH:MM", "for": "me" | a family name | ["Amma", "Appa"] | "everyone", ' +
    '"repeat"?: {"unit": "day"|"week"|"month"|"year", "every"?: N, "until_ist"?: "YYYY-MM-DD HH:MM"}}',
  async run(args, ctx) {
    let text = str(args.text);
    if (!text) return fail("text is required");
    const who = Array.isArray(args.for) && args.for.length === 1 ? args.for[0] : args.for;
    const contact = typeof who === "string" && isOneToContact(ctx.message, who) ? who.trim() : null;
    if (contact && !text.toLowerCase().includes(contact.toLowerCase())) text = `${contact} ku ${text}`;
    const dueAt = istToUnix(String(args.due_ist ?? ""));
    if (dueAt === null) return fail('due_ist must be "YYYY-MM-DD HH:MM" in IST');
    if (dueAt <= ctx.now) return fail(`that time (${unixToIst(dueAt)} IST) has already passed`);

    const people = await resolveRecipients(ctx, contact ? "me" : args.for);
    if (!contact && Array.isArray(people) && people.length === 1 && people[0].id === ctx.user.id) {
      // Saving Amma's reminder as the writer's own, without her name in it, would go wrong silently.
      const others = (await familyNames(ctx)).filter((n) => n !== ctx.user.name);
      const named = namedWithKu(ctx.message, others);
      if (named && named !== ctx.user.name.toLowerCase() && !text.toLowerCase().includes(named)) {
        return fail(
          `the message says "${named} ku". If the reminder is for ${named}, use that name in "for", or ask who they mean if it isn't a known name (${others.join(", ")}). ` +
            `If it is for the person writing, keep "${named}" in "text".`,
        );
      }
    }
    if (typeof people === "string") {
      return fail(`no family member called "${people}"; known names: ${(await familyNames(ctx)).join(", ")}. Ask who they mean.`);
    }

    let repeat: { unit: string; every: number; untilAt: number | null } | null = null;
    if (args.repeat !== undefined && args.repeat !== null) {
      if (typeof args.repeat !== "object" || Array.isArray(args.repeat)) {
        return fail('repeat must be {"unit": "day"|"week"|"month"|"year", "every": N}; only fixed intervals work, not e.g. "every weekday"');
      }
      const r = args.repeat as Record<string, unknown>;
      const unit = str(r.unit)?.toLowerCase().replace(/s$/, "");
      if (!unit || !UNITS.has(unit)) return fail('repeat.unit must be "day", "week", "month" or "year"');
      const every = r.every === undefined ? 1 : int(r.every);
      if (every === null || every < 1 || every > 365) return fail("repeat.every must be a whole number from 1");
      let untilAt: number | null = null;
      if (r.until_ist !== undefined && r.until_ist !== null) {
        untilAt = istToUnix(String(r.until_ist));
        if (untilAt === null || untilAt < dueAt) return fail('repeat.until_ist must be "YYYY-MM-DD HH:MM" in IST, after the first reminder');
      }
      repeat = { unit, every, untilAt };
    }

    // One transaction for everyone, so a failure can't leave only some people reminded.
    const stmts: D1PreparedStatement[] = [];
    for (const p of people) {
      if (repeat) {
        stmts.push(
          ctx.db
            .prepare(
              `INSERT INTO reminder_series (created_by, recipient_id, text, first_due_at, repeat_unit, repeat_every, until_at, created_at)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`,
            )
            .bind(ctx.user.id, p.id, text, dueAt, repeat.unit, repeat.every, repeat.untilAt, ctx.now),
        );
      }
      // For a repeat, last_insert_rowid() is the series row inserted just above.
      stmts.push(
        ctx.db
          .prepare(
            `INSERT INTO reminders (created_by, recipient_id, text, due_at, series_id, occurrence, created_at)
             VALUES (?1, ?2, ?3, ?4, ${repeat ? "last_insert_rowid()" : "NULL"}, 0, ?5) RETURNING id`,
          )
          .bind(ctx.user.id, p.id, text, dueAt, ctx.now),
      );
    }
    const ids = (await ctx.db.batch<{ id: number }>(stmts)).flatMap((r) => r.results.map((row) => row.id));
    const saved = people.map((p, i) => ({ id: ids[i], for: p.id === ctx.user.id ? "me" : p.name }));
    return {
      ok: true,
      // The reply written with the call would name the wrong person, so the model must write it again.
      ...(contact ? { needs_followup: true } : {}),
      saved,
      text,
      due_ist: unixToIst(dueAt),
      repeat: repeat ? { unit: repeat.unit, every: repeat.every } : null,
    };
  },
};

export const listReminders: Tool = {
  name: "list_reminders",
  kind: "read",
  doc: 'list_reminders {"scope"?: "mine" (for me, default) | "set_by_me" | "both"}',
  async run(args, ctx) {
    const scope = str(args.scope) ?? "mine";
    const where =
      scope === "set_by_me"
        ? "r.created_by = ?1"
        : scope === "both"
          ? "(r.created_by = ?1 OR r.recipient_id = ?1)"
          : "r.recipient_id = ?1";
    const rows = await ctx.db
      .prepare(
        `SELECT r.id, r.text, r.due_at, rc.name AS for_name, cb.name AS by_name,
                s.repeat_unit, s.repeat_every
         FROM reminders r
         JOIN users rc ON rc.id = r.recipient_id
         JOIN users cb ON cb.id = r.created_by
         LEFT JOIN reminder_series s ON s.id = r.series_id
         WHERE r.status = 'pending' AND ${where}
         ORDER BY r.due_at LIMIT 20`,
      )
      .bind(ctx.user.id)
      .all<{
        id: number;
        text: string;
        due_at: number;
        for_name: string;
        by_name: string;
        repeat_unit: string | null;
        repeat_every: number | null;
      }>();
    return {
      ok: true,
      reminders: rows.results.map((r) => ({
        id: r.id,
        text: r.text,
        due_ist: unixToIst(r.due_at),
        for: r.for_name,
        set_by: r.by_name,
        repeat: r.repeat_unit ? `every ${r.repeat_every} ${r.repeat_unit}` : null,
      })),
    };
  },
};

export const cancelReminder: Tool = {
  name: "cancel_reminder",
  kind: "write",
  doc: 'cancel_reminder {"id": reminder id} (stops a repeating reminder too)',
  async run(args, ctx) {
    const id = int(args.id);
    if (id === null) return fail("id is required; call list_reminders to find it");
    const row = await ownPending(ctx, id);
    if (!row) return fail(`no pending reminder ${id} that you set or receive`);
    // Cancels by series too: if the cron claims this occurrence first, the next one it queued is also cancelled.
    const stmts = [
      ctx.db
        .prepare("UPDATE reminders SET status = 'cancelled' WHERE status = 'pending' AND (id = ?1 OR series_id = ?2) RETURNING id")
        .bind(id, row.series_id),
    ];
    if (row.series_id !== null) {
      stmts.push(ctx.db.prepare("UPDATE reminder_series SET active = 0 WHERE id = ?1").bind(row.series_id));
    }
    const [cancelled] = await ctx.db.batch<{ id: number }>(stmts);
    if (row.series_id === null && cancelled.results.length === 0) return fail(`reminder ${id} is already being sent`);
    return { ok: true, cancelled: id, text: row.text, was_repeating: row.series_id !== null };
  },
};

export const updateReminder: Tool = {
  name: "update_reminder",
  kind: "write",
  doc: 'update_reminder {"id": reminder id, "due_ist"?: "YYYY-MM-DD HH:MM", "text"?: new text} (for "make it 7 instead")',
  async run(args, ctx) {
    const id = int(args.id);
    if (id === null) return fail("id is required");
    const row = await ownPending(ctx, id);
    if (!row) return fail(`no pending reminder ${id} that you set or receive`);
    const text = args.text === undefined ? row.text : str(args.text);
    if (!text) return fail("text cannot be empty");
    let dueAt = row.due_at;
    if (args.due_ist !== undefined) {
      const parsed = istToUnix(String(args.due_ist));
      if (parsed === null) return fail('due_ist must be "YYYY-MM-DD HH:MM" in IST');
      if (parsed <= ctx.now) return fail(`that time (${unixToIst(parsed)} IST) has already passed`);
      // "make it 7 instead": the model would have to guess AM or PM, so make it ask. Changing only the date is fine.
      const clock = unixToIst(parsed).slice(11);
      if (clock !== unixToIst(row.due_at).slice(11) && ctx.message && ampmUnclear(ctx.message, Number(clock.slice(0, 2)))) {
        return fail("nothing was changed: the person did not say AM or PM. Ask them which one, then update when they answer.");
      }
      dueAt = parsed;
    }
    const stmts: D1PreparedStatement[] = [];
    if (row.series_id !== null) {
      const series = await ctx.db
        .prepare("SELECT until_at FROM reminder_series WHERE id = ?1")
        .bind(row.series_id)
        .first<{ until_at: number | null }>();
      if (series?.until_at != null && dueAt > series.until_at) {
        return fail(`this repeating reminder ends at ${unixToIst(series.until_at)} IST, before the new time`);
      }
      // Shift the series anchor by the same amount, so later repeats move too. This runs before the
      // reminder update and only if that one will match, so a row the cron just claimed changes nothing.
      stmts.push(
        ctx.db
          .prepare(
            `UPDATE reminder_series SET text = ?1, first_due_at = first_due_at + ?2
             WHERE id = ?3 AND EXISTS (SELECT 1 FROM reminders WHERE id = ?4 AND status = 'pending' AND due_at = ?5)`,
          )
          .bind(text, dueAt - row.due_at, row.series_id, id, row.due_at),
      );
    }
    stmts.push(
      ctx.db
        .prepare("UPDATE reminders SET text = ?1, due_at = ?2 WHERE id = ?3 AND status = 'pending' AND due_at = ?4 RETURNING id")
        .bind(text, dueAt, id, row.due_at),
    );
    const res = await ctx.db.batch<{ id: number }>(stmts);
    if (res[res.length - 1].results.length === 0) return fail(`reminder ${id} was just sent or changed; nothing was updated`);
    return { ok: true, updated: id, text, due_ist: unixToIst(dueAt) };
  },
};
