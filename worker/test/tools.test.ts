import { beforeEach, describe, expect, it } from "vitest";
import { runTool, type ToolContext } from "../src/agent/tools";
import { makeDb, type TestDb } from "./helpers/d1";

const NOW = Date.UTC(2026, 11, 17, 14, 30) / 1000; // Thu 17 Dec 2026, 20:00 IST
const TOMORROW_10 = Date.UTC(2026, 11, 18, 4, 30) / 1000; // Fri 18 Dec, 10:00 IST

let t: TestDb;
let pavan: ToolContext;
let amma: ToolContext;

beforeEach(() => {
  t = makeDb();
  pavan = { db: t.db, user: t.addUser("Pavan"), now: NOW };
  amma = { db: t.db, user: t.addUser("Amma", "ta"), now: NOW };
});

describe("reminders", () => {
  it("adds a one-off reminder for me, in UTC", async () => {
    const r = await runTool("add_reminder", { text: "call the plumber", due_ist: "2026-12-18 10:00", for: "me" }, pavan);
    expect(r).toMatchObject({ ok: true, due_ist: "2026-12-18 10:00" });
    expect(t.rows("SELECT created_by, recipient_id, text, due_at, status, series_id FROM reminders")).toEqual([
      { created_by: 1, recipient_id: 1, text: "call the plumber", due_at: TOMORROW_10, status: "pending", series_id: null },
    ]);
  });

  it("resolves a family name case-insensitively, and reminds the writer about anyone without a login", async () => {
    await runTool("add_reminder", { text: "pay the EB bill", due_ist: "2026-12-18 18:00", for: "amma" }, pavan);
    expect(t.rows("SELECT created_by, recipient_id FROM reminders")).toEqual([{ created_by: 1, recipient_id: 2 }]);

    const r = await runTool("add_reminder", { text: "x", due_ist: "2026-12-18 18:00", for: "Paati" }, pavan);
    expect(r).toMatchObject({ ok: true, needs_followup: true, saved: [{ for: "me" }], text: "Paati: x", no_login_yet: ["Paati"] });
    expect(t.rows("SELECT recipient_id, text FROM reminders WHERE id > 1")).toEqual([{ recipient_id: 1, text: "Paati: x" }]);
  });

  it("finds people by what the others call them, but not for the person themselves", async () => {
    t.rows("INSERT INTO users (name, token_hash, called, created_at) VALUES ('Hema', 'h-hema', 'Chithi, Akka', 0) RETURNING id");
    const hema = { ...pavan, user: { id: 3, name: "Hema", lang: "ta" as const, daily_limit: null } };
    const add = (who: string, user: typeof pavan) => runTool("add_reminder", { text: "x", due_ist: "2026-12-18 18:00", for: who }, user);
    for (const who of ["chithi", "AKKA", "அக்கா", "Hema"]) expect(await add(who, pavan)).toMatchObject({ saved: [{ for: "Hema" }] });
    expect(await add("mom", pavan)).toMatchObject({ saved: [{ for: "Amma" }] });
    expect(await add("akka", hema)).toMatchObject({ saved: [{ for: "me" }], text: "akka: x" });
  });

  it("makes one reminder each for everyone", async () => {
    const r = await runTool("add_reminder", { text: "family dinner", due_ist: "2026-12-19 19:30", for: "everyone" }, pavan);
    expect(r.ok).toBe(true);
    expect(t.rows("SELECT recipient_id FROM reminders ORDER BY recipient_id")).toEqual([{ recipient_id: 1 }, { recipient_id: 2 }]);
  });

  it("rejects past and malformed times", async () => {
    expect((await runTool("add_reminder", { text: "x", due_ist: "2026-12-17 19:00" }, pavan)).ok).toBe(false);
    expect((await runTool("add_reminder", { text: "x", due_ist: "tomorrow 10am" }, pavan)).ok).toBe(false);
    expect(t.rows("SELECT id FROM reminders")).toHaveLength(0);
  });

  it("creates a series and its first pending occurrence for a repeat", async () => {
    const r = await runTool(
      "add_reminder",
      { text: "pay EB bill", due_ist: "2027-01-05 09:00", for: "me", repeat: { unit: "months", every: 1 } },
      pavan,
    );
    expect(r.ok).toBe(true);
    const [s] = t.rows<any>("SELECT * FROM reminder_series");
    expect(s).toMatchObject({ repeat_unit: "month", repeat_every: 1, active: 1, first_due_at: Date.UTC(2027, 0, 5, 3, 30) / 1000 });
    expect(t.rows("SELECT series_id, occurrence, status FROM reminders")).toEqual([{ series_id: s.id, occurrence: 0, status: "pending" }]);
  });

  it("saves a message that arrives twice only once, but keeps reminders that differ", async () => {
    const add = (extra: object = {}, who = pavan) =>
      runTool("add_reminder", { text: "take a shower", due_ist: "2026-12-18 10:00", for: "me", ...extra }, who) as Promise<any>;
    const first = await add();
    expect((await Promise.all([add(), add({ text: "Take a shower" })])).map((r) => r.saved)).toEqual([first.saved, first.saved]);
    const daily = { repeat: { unit: "day" } };
    const series = await add(daily);
    expect(series.saved[0].id).not.toBe(first.saved[0].id);
    expect((await add(daily)).saved).toEqual(series.saved);
    expect((await add({ ...daily, for: "everyone" })).saved).toEqual([...series.saved, { id: 3, for: "Amma" }]);
    expect(t.rows("SELECT id FROM reminder_series")).toHaveLength(2);
    expect(t.rows("SELECT id FROM reminders")).toHaveLength(3);

    await add({ due_ist: "2026-12-18 11:00" });
    await add({ text: "eat" });
    await add({ repeat: { unit: "day", every: 2 } });
    await add({ repeat: { unit: "day", until_ist: "2026-12-30 10:00" } });
    await add({}, amma);
    expect(t.rows("SELECT id FROM reminders")).toHaveLength(8);

    await runTool("cancel_reminder", { id: first.saved[0].id }, pavan);
    expect((await add()).saved[0].id).toBe(9); // set again after cancelling
  });

  it("sees a name that is already in the text, however it is capitalised", async () => {
    const add = (message: string, text: string) => runTool("add_reminder", { text, due_ist: "2026-12-18 18:00", for: "me" }, { ...pavan, message }) as Promise<any>;
    expect(await add("Remind Amma's tablet to me, call amma", "call amma")).toMatchObject({ ok: true, text: "call amma" });
    expect((await add("Remind Amma to walk", "walk")).ok).toBe(false); // the name really is missing
  });

  it("lists, updates and cancels only reminders you set or receive", async () => {
    await runTool("add_reminder", { text: "call the plumber", due_ist: "2026-12-18 10:00" }, pavan);
    await runTool("add_reminder", { text: "temple", due_ist: "2026-12-20 06:00", repeat: { unit: "week" } }, amma);

    const mine = (await runTool("list_reminders", {}, pavan)) as any;
    expect(mine.reminders).toEqual([
      { id: 1, text: "call the plumber", due_ist: "2026-12-18 10:00", for: "Pavan", set_by: "Pavan", repeat: null },
    ]);

    expect((await runTool("cancel_reminder", { id: 2 }, pavan)).ok).toBe(false); // Amma's own reminder
    expect((await runTool("update_reminder", { id: 1, due_ist: "2026-12-18 07:00" }, pavan)).ok).toBe(true);
    expect(t.rows("SELECT due_at FROM reminders WHERE id = 1")).toEqual([{ due_at: Date.UTC(2026, 11, 18, 1, 30) / 1000 }]);

    expect((await runTool("cancel_reminder", { id: 2 }, amma)).ok).toBe(true);
    expect(t.rows("SELECT status FROM reminders WHERE id = 2")).toEqual([{ status: "cancelled" }]);
    expect(t.rows("SELECT active FROM reminder_series")).toEqual([{ active: 0 }]);
  });

  it("moves a series anchor when its next occurrence is moved", async () => {
    await runTool("add_reminder", { text: "walk", due_ist: "2026-12-18 06:00", repeat: { unit: "day" } }, pavan);
    await runTool("update_reminder", { id: 1, due_ist: "2026-12-18 07:00" }, pavan);
    expect(t.rows("SELECT first_due_at FROM reminder_series")).toEqual([{ first_due_at: Date.UTC(2026, 11, 18, 1, 30) / 1000 }]);
  });
});

describe("reminder edge cases", () => {
  const base = { text: "walk", due_ist: "2026-12-18 06:00" };

  it("rejects repeats it can't do instead of saving a one-off", async () => {
    for (const repeat of ["every weekday", ["day"], true]) {
      expect((await runTool("add_reminder", { ...base, repeat }, pavan)).ok).toBe(false);
    }
    expect(t.rows("SELECT id FROM reminders")).toHaveLength(0);
    expect((await runTool("add_reminder", { ...base, repeat: null }, pavan)).ok).toBe(true);
  });

  it("keeps the person's name when the model leaves it out, in every language", async () => {
    const save = async (message: string, text: string) => ((await runTool("add_reminder", { ...base, text, for: "me" }, { ...pavan, message })) as any).text;
    expect(await save("பாட்டிக்கு நாளை காலை 8 மணிக்கு மாத்திரை போட நினைவூட்டு", "மாத்திரை போட")).toBe("பாட்டி: மாத்திரை போட");
    expect(await save("தாத்தாவுக்கு மாத்திரை", "மாத்திரை போட")).toBe("தாத்தா: மாத்திரை போட");
    expect(await save("remind grandma to lock the door", "lock the door")).toBe("Grandma: lock the door");
    expect(await save("remind me to lock the door", "lock the door")).toBe("lock the door");
    expect(await save("வங்கிக்கு போக நினைவூட்டு", "வங்கிக்கு போக")).toBe("வங்கிக்கு போக");
  });

  it("takes a list of names, and saves nothing if one is not a name", async () => {
    for (const who of [[], 5, {}, [5], ["Amma", ""]]) {
      expect((await runTool("add_reminder", { ...base, for: who }, pavan)).ok).toBe(false);
    }
    expect(t.rows("SELECT id FROM reminders")).toHaveLength(0);
    const r = (await runTool("add_reminder", { ...base, for: ["Amma", "me", "amma"] }, pavan)) as any;
    expect(r.saved).toEqual([{ id: 1, for: "Amma" }, { id: 2, for: "me" }]);
    await runTool("add_reminder", { ...base, due_ist: "2026-12-19 18:00", for: ["Amma", "Paati"] }, pavan);
    expect(t.rows("SELECT recipient_id, text FROM reminders WHERE id > 2 ORDER BY id")).toEqual([
      { recipient_id: 2, text: base.text },
      { recipient_id: 1, text: `Paati: ${base.text}` },
    ]);
  });

  it("links each person's repeat to their own series", async () => {
    await runTool("add_reminder", { ...base, for: "everyone", repeat: { unit: "day" } }, pavan);
    expect(
      t.rows("SELECT r.recipient_id AS r, s.recipient_id AS s FROM reminders r JOIN reminder_series s ON s.id = r.series_id ORDER BY r.id"),
    ).toEqual([{ r: 1, s: 1 }, { r: 2, s: 2 }]);
  });

  /** A context where the cron claims reminder 1 right after the tool has looked it up. */
  function racing(ctx: ToolContext, alsoQueueNext = false): ToolContext {
    const db = {
      prepare: (sql: string) => ctx.db.prepare(sql),
      batch: async (stmts: D1PreparedStatement[]) => {
        await ctx.db.prepare("UPDATE reminders SET status = 'sending' WHERE id = 1").run();
        if (alsoQueueNext) {
          await ctx.db
            .prepare(
              "INSERT INTO reminders (created_by, recipient_id, text, due_at, series_id, occurrence, created_at) SELECT created_by, recipient_id, text, due_at + 86400, series_id, 1, 0 FROM reminders WHERE id = 1",
            )
            .run();
        }
        return ctx.db.batch(stmts);
      },
    } as unknown as D1Database;
    return { ...ctx, db };
  }

  it("changes nothing when the cron claims the reminder mid-update", async () => {
    await runTool("add_reminder", { ...base, repeat: { unit: "day" } }, pavan);
    const before = t.rows("SELECT * FROM reminder_series");
    expect((await runTool("update_reminder", { id: 1, due_ist: "2026-12-18 07:00" }, racing(pavan))).ok).toBe(false);
    expect(t.rows("SELECT * FROM reminder_series")).toEqual(before);
  });

  it("cancel fails for a one-off being sent, but still stops a series and its next occurrence", async () => {
    await runTool("add_reminder", base, pavan);
    expect((await runTool("cancel_reminder", { id: 1 }, racing(pavan))).ok).toBe(false);

    t = makeDb();
    const me = { db: t.db, user: t.addUser("Pavan"), now: NOW };
    await runTool("add_reminder", { ...base, repeat: { unit: "day" } }, me);
    expect((await runTool("cancel_reminder", { id: 1 }, racing(me, true))).ok).toBe(true);
    expect(t.rows("SELECT status FROM reminders ORDER BY id")).toEqual([{ status: "sending" }, { status: "cancelled" }]);
    expect(t.rows("SELECT active FROM reminder_series")).toEqual([{ active: 0 }]);
  });

  it("won't move a repeat past its end date", async () => {
    await runTool("add_reminder", { ...base, repeat: { unit: "day", until_ist: "2026-12-20 06:00" } }, pavan);
    expect((await runTool("update_reminder", { id: 1, due_ist: "2026-12-21 06:00" }, pavan)).ok).toBe(false);
    expect((await runTool("update_reminder", { id: 1, due_ist: "2026-12-19 06:00" }, pavan)).ok).toBe(true);
  });
});

describe("lists", () => {
  it("matches whole words when ticking, with simple plurals", async () => {
    await runTool("add_item", { items: ["pineapple", "toor dal", "eggs"] }, pavan);
    const r = (await runTool("tick_item", { items: ["apple", "dal", "egg"] }, pavan)) as any;
    expect(r).toMatchObject({ ticked: ["toor dal", "eggs"], not_found: ["apple"], needs_followup: true });
  });

  it("knows list names with the word list in them, and reports a repeated item once", async () => {
    for (const list of ["chore list", "chores list", "வீட்டு வேலை லிஸ்ட்"]) {
      expect(((await runTool("show_list", { list }, pavan)) as any).list).toBe("chores");
    }
    await runTool("add_item", { items: ["milk"] }, pavan);
    const r = (await runTool("add_item", { items: ["milk", "Milk"] }, pavan)) as any;
    expect(r).toMatchObject({ added: [], already_on_list: ["milk"], needs_followup: true });
  });

  it("adds items, skips ones already on the list, shows and ticks them", async () => {
    const a = (await runTool("add_item", { items: ["milk", "eggs"] }, pavan)) as any;
    expect(a).toMatchObject({ ok: true, list: "groceries", added: ["milk", "eggs"] });
    const b = (await runTool("add_item", { list: "மளிகை", items: ["Milk", "bread"] }, amma)) as any;
    expect(b).toMatchObject({ added: ["bread"], already_on_list: ["Milk"] });
    expect(t.rows("SELECT list, text, done, added_by FROM list_items ORDER BY id")).toEqual([
      { list: "groceries", text: "milk", done: 0, added_by: 1 },
      { list: "groceries", text: "eggs", done: 0, added_by: 1 },
      { list: "groceries", text: "bread", done: 0, added_by: 2 },
    ]);

    const tick = (await runTool("tick_item", { items: ["MILK", "jam"] }, pavan)) as any;
    expect(tick).toMatchObject({ ticked: ["milk"], not_found: ["jam"] });
    expect(((await runTool("show_list", { list: "grocery" }, pavan)) as any).items).toEqual(["eggs", "bread"]);
  });

  it("treats egg and eggs as the same item, but not apple and pineapple", async () => {
    await runTool("add_item", { items: ["eggs", "pineapple"] }, pavan);
    const r = (await runTool("add_item", { items: ["egg", "apple", "apples", "egg tray"] }, pavan)) as any;
    expect(r).toMatchObject({ added: ["apple", "egg tray"], already_on_list: ["egg"] });
  });

  it("asks which one when a partial name matches several items", async () => {
    await runTool("add_item", { items: ["toor dal", "moong dal"] }, pavan);
    const r = (await runTool("tick_item", { items: ["dal"] }, pavan)) as any;
    expect(r.ticked).toEqual([]);
    expect(r.ambiguous).toEqual([{ item: "dal", matches: ["toor dal", "moong dal"] }]);
  });

  it("rejects unknown lists", async () => {
    expect((await runTool("add_item", { list: "wishlist", items: ["car"] }, pavan)).ok).toBe(false);
  });
});

describe("expenses", () => {
  it("stores paise, normalizes Tamil categories, and sums a month in IST", async () => {
    await runTool("add_expense", { amount_rupees: 450, category: "Vegetables" }, pavan);
    await runTool("add_expense", { amount_rupees: "99.99", category: "காய்கறி" }, amma);
    await runTool("add_expense", { amount_rupees: 1200, category: "petrol", date_ist: "2026-11-30" }, pavan);
    expect(t.rows("SELECT user_id, amount_paise, category FROM expenses ORDER BY id")).toEqual([
      { user_id: 1, amount_paise: 45000, category: "vegetables" },
      { user_id: 2, amount_paise: 9999, category: "vegetables" },
      { user_id: 1, amount_paise: 120000, category: "petrol" },
    ]);

    const dec = (await runTool("expense_summary", {}, pavan)) as any;
    expect(dec).toMatchObject({ month: "2026-12", total_rupees: 549.99, by_category: [{ category: "vegetables", rupees: 549.99, entries: 2 }] });
    const mine = (await runTool("expense_summary", { who: "me" }, pavan)) as any;
    expect(mine.total_rupees).toBe(450);
    expect(((await runTool("expense_summary", { month: "2026-11" }, pavan)) as any).total_rupees).toBe(1200);
  });

  it("rejects bad amounts and future dates", async () => {
    expect((await runTool("add_expense", { amount_rupees: -5, category: "x" }, pavan)).ok).toBe(false);
    expect((await runTool("add_expense", { amount_rupees: 10 }, pavan)).ok).toBe(false);
    expect((await runTool("add_expense", { amount_rupees: 10, category: "x", date_ist: "2026-12-25" }, pavan)).ok).toBe(false);
    expect(t.rows("SELECT id FROM expenses")).toHaveLength(0);
  });

  it("treats a blank or padded date as today, even before noon", async () => {
    const morning = { ...pavan, now: Date.UTC(2026, 11, 18, 3, 0) / 1000 }; // 08:30 IST
    for (const date_ist of ["", " 2026-12-18 ", null]) {
      expect(await runTool("add_expense", { amount_rupees: 10, category: "x", date_ist }, morning)).toMatchObject({ ok: true, date_ist: "2026-12-18" });
    }
  });

  it("reads who in any case and rejects other people", async () => {
    expect(((await runTool("expense_summary", { who: "Me" }, pavan)) as any).who).toBe("me");
    expect((await runTool("expense_summary", { who: "Amma" }, pavan)).ok).toBe(false);
  });

  it("never throws on an unknown tool", async () => {
    expect(await runTool("drop_tables", {}, pavan)).toEqual({ ok: false, error: 'unknown tool "drop_tables"' });
  });
});
