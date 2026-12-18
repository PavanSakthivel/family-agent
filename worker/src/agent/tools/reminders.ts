import { ampmUnclear } from "../../util/ampm";
import { istToUnix, unixToIst } from "../../util/time";
import { findPerson, loadFamily, namedInMessage, namesFor, type Person } from "../people";
import { type Tool, type ToolContext, fail, int, str } from "./types";

const SELF_WORDS = new Set(["me", "myself", "i", "self", "நான்", "எனக்கு", "என்னை", "எனக்கே", "enaku", "enakku", "naan", "ennai"]);
const EVERYONE_WORDS = new Set(["everyone", "everybody", "all", "family", "எல்லாருக்கும்", "எல்லோருக்கும்", "அனைவருக்கும்", "ellarukum", "ellarukkum", "ellorukkum", "ellarum"]);
const UNITS = new Set(["day", "week", "month", "year"]);

/**
 * Resolves who a reminder is for, from one name or a list of names. Names that aren't in the family come back
 * in `unknown`. A string means the value makes no sense at all.
 */
export function resolveRecipients(ctx: ToolContext, family: Person[], who: unknown): { people: Person[]; unknown: string[] } | string {
  const list = Array.isArray(who) ? who : [who ?? "me"];
  if (list.length === 0) return "[]";
  const people = new Map<number, Person>();
  const unknown: string[] = [];
  for (const w of list) {
    if (typeof w !== "string") return JSON.stringify(w);
    const name = str(w, 60);
    if (!name && Array.isArray(who)) return JSON.stringify(w);
    const n = name?.toLowerCase();
    if (n && EVERYONE_WORDS.has(n)) for (const p of family) people.set(p.id, p);
    else {
      const found = !n || SELF_WORDS.has(n) ? { id: ctx.user.id, name: ctx.user.name, called: [] } : findPerson(family, n, ctx.user);
      if (found) people.set(found.id, found);
      else unknown.push(name!);
    }
  }
  return { people: [...people.values()], unknown };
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
  return !!n && new RegExp(`\\b${n}\\s*(?:v?u?k?ku)?\\s+(?:${TIME_WORD}\\s+)*(?:call|phone|message|msg)\\s+pann(?:a|anum)\\b`, "i").test(message ?? "");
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
    const family = await loadFamily(ctx.db);
    // The message says "amma" while the model may answer "Hema", so look for every name of theirs.
    const names = typeof who === "string" ? namesFor(family, who, ctx.user) : [];
    const contact = names.find((n) => isOneToContact(ctx.message, n)) ?? null;
    if (contact && !names.some((n) => text!.toLowerCase().includes(n.toLowerCase()))) text = `${contact} ku ${text}`;
    const dueAt = istToUnix(String(args.due_ist ?? ""));
    if (dueAt === null) return fail('due_ist must be "YYYY-MM-DD HH:MM" in IST');
    if (dueAt <= ctx.now) return fail(`that time (${unixToIst(dueAt)} IST) has already passed`);

    const found = resolveRecipients(ctx, family, contact ? "me" : args.for);
    if (typeof found === "string") return fail(`"for" can't be ${found}; use "me", a name or a list of names`);
    const { people, unknown } = found;
    if (!contact && unknown.length === 0 && people.length === 1 && people[0].id === ctx.user.id) {
      // Saving Amma's reminder as the writer's own, without her name in it, would go wrong silently.
      const named = namedInMessage(ctx.message, family, ctx.user);
      if (named && !text.toLowerCase().includes(named.toLowerCase())) {
        const person = findPerson(family, named, ctx.user);
        if (person) {
          return fail(`the message mentions ${named}. If the reminder is for them, use "for": "${person.name}". If it is for the person writing, keep "${named}" in "text".`);
        }
        unknown.push(named[0].toUpperCase() + named.slice(1));
      }
    }
    // Someone without a login can't get a notification, so the person writing is reminded to tell them.
    let tellText: string | null = null;
    if (unknown.length) {
      const missing = unknown.filter((n) => !text!.toLowerCase().includes(n.toLowerCase()));
      tellText = missing.length ? `${missing.join(", ")}: ${text}` : text;
      if (!people.some((p) => p.id === ctx.user.id)) people.push({ id: ctx.user.id, name: ctx.user.name, called: [] });
    }
    const textFor = (p: Person) => (tellText && p.id === ctx.user.id ? tellText : text!);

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

    // One transaction for everyone, so a failure can't leave only some people reminded. A message that arrives twice
    // (a double tap on Send) finds the reminder already waiting and doesn't save it again.
    const same = `r.status = 'pending' AND r.created_by = ?1 AND r.recipient_id = ?2 AND lower(r.text) = lower(?3) AND r.due_at = ?4
                  AND s.repeat_unit IS ?5 AND s.repeat_every IS ?6 AND s.until_at IS ?7`;
    const existing = `SELECT r.id FROM reminders r LEFT JOIN reminder_series s ON s.id = r.series_id WHERE ${same}`;
    const stmts: D1PreparedStatement[] = [];
    for (const p of people) {
      const key = [ctx.user.id, p.id, textFor(p), dueAt, repeat?.unit ?? null, repeat?.every ?? null, repeat?.untilAt ?? null];
      stmts.push(
        ...(repeat
          ? [
              ctx.db
                .prepare(
                  `INSERT INTO reminder_series (created_by, recipient_id, text, first_due_at, repeat_unit, repeat_every, until_at, created_at)
                   SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE NOT EXISTS (${existing})`,
                )
                .bind(...key, ctx.now),
              // The series just inserted is the only one that has no reminder yet.
              ctx.db
                .prepare(
                  `INSERT INTO reminders (created_by, recipient_id, text, due_at, series_id, occurrence, created_at)
                   SELECT s.created_by, s.recipient_id, s.text, s.first_due_at, s.id, 0, ?1 FROM reminder_series s
                   WHERE s.created_by = ?2 AND NOT EXISTS (SELECT 1 FROM reminders r WHERE r.series_id = s.id)`,
                )
                .bind(ctx.now, ctx.user.id),
            ]
          : [
              ctx.db
                .prepare(
                  `INSERT INTO reminders (created_by, recipient_id, text, due_at, occurrence, created_at)
                   SELECT ?1, ?2, ?3, ?4, 0, ?8 WHERE NOT EXISTS (${existing})`,
                )
                .bind(...key, ctx.now),
            ]),
        ctx.db.prepare(`${existing} ORDER BY r.id LIMIT 1`).bind(...key),
      );
    }
    const results = await ctx.db.batch<{ id: number }>(stmts);
    const perPerson = stmts.length / people.length;
    const ids = people.map((_, i) => results[(i + 1) * perPerson - 1].results[0].id);
    const saved = people.map((p, i) => ({ id: ids[i], for: p.id === ctx.user.id ? "me" : p.name }));
    return {
      ok: true,
      // The reply written with the call would name the wrong person, so the model must write it again.
      ...(contact || tellText ? { needs_followup: true } : {}),
      saved,
      text: people.length === 1 ? textFor(people[0]) : text,
      ...(tellText
        ? { no_login_yet: unknown, note: `${unknown.join(" and ")} can't get notifications yet, so the person writing will be reminded, to pass it on. Say that naturally in a few words; don't ask who it is.` }
        : {}),
      ...(contact ? { note: `the person writing gets this reminder, and ${contact} gets nothing. Say you will remind them ("ungaluku", "you") to contact ${contact}.` } : {}),
      due_ist: unixToIst(dueAt),
      repeat: repeat ? { unit: repeat.unit, every: repeat.every } : null,
    };
  },
};

interface PendingReminder {
  id: number;
  text: string;
  due_at: number;
  created_by: number;
  recipient_id: number;
  for_name: string;
  by_name: string;
  repeat_unit: string | null;
  repeat_every: number | null;
}

/** Reminders still to come for this person ("mine"), set by them, or both. Soonest first. */
export async function pendingReminders(db: D1Database, userId: number, scope: string, limit: number): Promise<PendingReminder[]> {
  const where =
    scope === "set_by_me"
      ? "r.created_by = ?1"
      : scope === "both"
        ? "(r.created_by = ?1 OR r.recipient_id = ?1)"
        : "r.recipient_id = ?1";
  const rows = await db
    .prepare(
      `SELECT r.id, r.text, r.due_at, r.created_by, r.recipient_id, rc.name AS for_name, cb.name AS by_name,
              s.repeat_unit, s.repeat_every
       FROM reminders r
       JOIN users rc ON rc.id = r.recipient_id
       JOIN users cb ON cb.id = r.created_by
       LEFT JOIN reminder_series s ON s.id = r.series_id
       WHERE r.status = 'pending' AND ${where}
       ORDER BY r.due_at LIMIT ?2`,
    )
    .bind(userId, limit)
    .all<PendingReminder>();
  return rows.results;
}

export const listReminders: Tool = {
  name: "list_reminders",
  kind: "read",
  doc: 'list_reminders {"scope"?: "mine" (for me, default) | "set_by_me" | "both"}',
  async run(args, ctx) {
    const rows = await pendingReminders(ctx.db, ctx.user.id, str(args.scope) ?? "mine", 20);
    return {
      ok: true,
      reminders: rows.map((r) => ({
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
