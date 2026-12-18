import { beforeEach, describe, expect, it } from "vitest";
import { cleanUp, isCleanupTime, runReminders } from "../src/cron/reminders";
import { runTool } from "../src/agent/tools";
import type { User } from "../src/auth";
import { MAX_DEVICES, removeSubscription, saveSubscription } from "../src/push/subscriptions";
import type { SendResult, Subscription } from "../src/push/webpush";
import { nextOccurrence, occurrenceDue, type Series } from "../src/util/repeat";
import { istToUnix, unixToIst } from "../src/util/time";
import { makeDb, type TestDb } from "./helpers/d1";

const ist = (s: string) => istToUnix(s)!;
const NOW = ist("2026-12-17 20:00");

describe("repeat dates", () => {
  const dates = (s: Series, n: number) => Array.from({ length: n }, (_, i) => unixToIst(occurrenceDue(s, i)));
  const from = (first: string, repeat_unit: Series["repeat_unit"], repeat_every = 1): Series => ({ first_due_at: ist(first), repeat_unit, repeat_every });

  it("steps days, weeks, months and years in IST, and keeps the 31st", () => {
    expect(dates(from("2026-12-31 00:30", "day"), 3)).toEqual(["2026-12-31 00:30", "2027-01-01 00:30", "2027-01-02 00:30"]);
    expect(dates(from("2026-12-17 23:59", "week", 2), 2)).toEqual(["2026-12-17 23:59", "2026-12-31 23:59"]);
    expect(dates(from("2027-01-31 09:00", "month"), 4)).toEqual(["2027-01-31 09:00", "2027-02-28 09:00", "2027-03-31 09:00", "2027-04-30 09:00"]);
    expect(dates(from("2026-11-30 02:00", "month", 3), 3)).toEqual(["2026-11-30 02:00", "2027-02-28 02:00", "2027-05-30 02:00"]);
    expect(dates(from("2028-02-29 05:00", "year"), 5)).toEqual(["2028-02-29 05:00", "2029-02-28 05:00", "2030-02-28 05:00", "2031-02-28 05:00", "2032-02-29 05:00"]);
  });

  it("skips to the first future one after an outage", () => {
    const daily = from("2026-12-10 08:00", "day");
    expect(nextOccurrence(daily, 0, NOW)).toEqual({ occurrence: 8, dueAt: ist("2026-12-18 08:00") });
    expect(nextOccurrence(daily, 0, ist("2026-12-11 08:00"))).toEqual({ occurrence: 2, dueAt: ist("2026-12-12 08:00") });
  });
});

describe("reminder delivery", () => {
  let t: TestDb;
  let pavan: User;
  let amma: User;
  let pushed: { to: string; title: string; body: string; tag: string }[];
  let answer: (s: Subscription) => SendResult | Promise<SendResult>;
  const send = async (s: Subscription, payload: string) => {
    pushed.push({ to: s.endpoint, ...JSON.parse(payload) });
    return answer(s);
  };
  const run = (now: number) => runReminders(t.db, now, send);
  const device = (u: User, name: string, at = NOW) => saveSubscription(t.db, u.id, { endpoint: name, p256dh: "p", auth: "a" }, at);
  const remind = (text: string, due_ist: string, extra: object = {}) =>
    runTool("add_reminder", { text, due_ist, for: "me", ...extra }, { db: t.db, user: pavan, now: NOW }) as Promise<any>;
  const rows = () => t.rows("SELECT id, status, occurrence, due_at FROM reminders ORDER BY id").map((r: any) => `${r.id} ${r.status} ${r.occurrence} ${unixToIst(r.due_at)}`);

  beforeEach(async () => {
    t = makeDb();
    pavan = t.addUser("Pavan");
    amma = t.addUser("Amma", "ta");
    pushed = [];
    answer = () => ({ ok: true });
    await device(pavan, "pavan-phone");
    await device(amma, "amma-phone");
  });

  it("sends when due, not before, and exactly once", async () => {
    await remind("drink water", "2026-12-17 20:02");
    expect(await run(NOW + 60)).toEqual({ sent: 0, failed: 0 });
    expect(await run(NOW + 120)).toEqual({ sent: 1, failed: 0 });
    expect(await run(NOW + 180)).toEqual({ sent: 0, failed: 0 });
    expect(pushed).toEqual([{ to: "pavan-phone", title: "drink water", body: "8:02 PM", tag: "reminder-1" }]);
    expect(t.rows("SELECT status, sent_at, error FROM reminders")).toEqual([{ status: "sent", sent_at: NOW + 120, error: null }]);
  });

  it("sends once even when two runs overlap, also for a repeat", async () => {
    await remind("drink water", "2026-12-17 20:02");
    await remind("tablet", "2026-12-17 20:02", { repeat: { unit: "day" } });
    await Promise.all([run(NOW + 120), run(NOW + 120), run(NOW + 121)]);
    expect(pushed.map((p) => p.title).sort()).toEqual(["drink water", "tablet"]);
    expect(rows()).toEqual(["1 sent 0 2026-12-17 20:02", "2 sent 0 2026-12-17 20:02", "3 pending 1 2026-12-18 20:02"]);
  });

  it("goes to the other person's phone and says who it is from", async () => {
    await remind("pay the EB bill", "2026-12-17 20:02", { for: "amma" });
    await run(NOW + 120);
    expect(pushed).toEqual([{ to: "amma-phone", title: "Pavan: pay the EB bill", body: "8:02 PM", tag: "reminder-1" }]);
  });

  it("sends one late push after an outage and schedules the next repeat in the future", async () => {
    await remind("tablet", "2026-12-18 08:00", { repeat: { unit: "day" } });
    await remind("மருந்து", "2026-12-18 09:00", { for: "amma" });
    await run(ist("2026-12-21 10:00"));
    expect(pushed.map((p) => [p.title, p.body])).toEqual([
      ["tablet", "Late: this was for 18/12 8:00 AM"],
      ["Pavan: மருந்து", "தாமதம்: 18/12 9:00 AM மணிக்கு வந்திருக்கணும்"],
    ]);
    expect(rows()).toEqual(["1 sent 0 2026-12-18 08:00", "2 sent 0 2026-12-18 09:00", "3 pending 4 2026-12-22 08:00"]);
  });

  it("keeps a series going when a send fails, and ends it at its last date", async () => {
    await remind("tablet", "2026-12-17 20:02", { repeat: { unit: "day", until_ist: "2026-12-18 21:00" } });
    answer = () => ({ ok: false, expired: false, error: "HTTP 500: down" });
    expect(await run(NOW + 120)).toEqual({ sent: 0, failed: 1 });
    expect(t.rows("SELECT error FROM reminders WHERE id = 1")).toEqual([{ error: "HTTP 500: down" }]);
    answer = () => ({ ok: true });
    await run(NOW + 120 + 86400);
    expect(rows()).toEqual(["1 failed 0 2026-12-17 20:02", "2 sent 1 2026-12-18 20:02"]);
  });

  it("does not bring back a cancelled series or send a cancelled reminder", async () => {
    await remind("tablet", "2026-12-17 20:02", { repeat: { unit: "day" } });
    await runTool("cancel_reminder", { id: 1 }, { db: t.db, user: pavan, now: NOW });
    await run(NOW + 120);
    expect(pushed).toEqual([]);
    expect(rows()).toEqual(["1 cancelled 0 2026-12-17 20:02"]);
  });

  it("marks a stuck send as failed and never sends it again", async () => {
    await remind("x", "2026-12-17 20:02");
    t.rows("UPDATE reminders SET status = 'sending', claimed_at = ?1 RETURNING id", NOW + 120);
    await run(NOW + 120 + 600);
    expect(rows()[0]).toContain("sending");
    await run(NOW + 120 + 601);
    expect(t.rows("SELECT status, error FROM reminders")).toEqual([{ status: "failed", error: "stuck in sending" }]);
    expect(pushed).toEqual([]);
  });

  it("reaches every device, drops expired ones, and counts as sent if one worked", async () => {
    await device(pavan, "pavan-laptop", NOW + 1);
    answer = (s) => (s.endpoint === "pavan-phone" ? { ok: false, expired: true, error: "HTTP 410: gone" } : { ok: true });
    await remind("x", "2026-12-17 20:02");
    expect(await run(NOW + 120)).toEqual({ sent: 1, failed: 0 });
    expect(pushed.map((p) => p.to)).toEqual(["pavan-laptop", "pavan-phone"]);
    expect(t.rows("SELECT endpoint FROM push_subscriptions ORDER BY id")).toEqual([{ endpoint: "amma-phone" }, { endpoint: "pavan-laptop" }]);
  });

  it("says why when nobody signed up, and one broken send doesn't stop the others", async () => {
    await removeSubscription(t.db, pavan.id, "pavan-phone");
    await remind("x", "2026-12-17 20:02");
    await remind("y", "2026-12-17 20:02", { for: "amma" });
    expect(await run(NOW + 120)).toEqual({ sent: 1, failed: 1 });
    expect(t.rows("SELECT error FROM reminders WHERE id = 1")).toEqual([{ error: "no device has notifications turned on" }]);
    await remind("z", "2026-12-17 20:05", { for: "everyone" });
    await device(pavan, "pavan-phone");
    answer = (s) => { if (s.endpoint === "pavan-phone") throw new Error("boom"); return { ok: true }; };
    expect(await run(NOW + 300)).toEqual({ sent: 1, failed: 1 });
  });

  it("stays inside the free plan's 50 outside requests, even when every send is tried twice", async () => {
    for (let i = 0; i < 4; i++) await device(pavan, `d${i}`, NOW + i);
    for (let i = 0; i < 12; i++) await remind(`r${i}`, "2026-12-17 20:02");
    answer = () => ({ ok: false, expired: false, error: "HTTP 503" });
    await run(NOW + 120);
    expect(pushed.length * 2).toBeLessThanOrEqual(50);
  });

  it("tries again next minute when the list of devices can't be read, instead of losing the reminder", async () => {
    await remind("tablet", "2026-12-17 20:02", { repeat: { unit: "day" } });
    const broken = {
      prepare: (sql: string) => {
        if (/FROM push_subscriptions/.test(sql)) throw new Error("D1 is busy");
        return t.db.prepare(sql);
      },
      batch: (s: D1PreparedStatement[]) => t.db.batch(s),
    } as unknown as D1Database;
    expect(await runReminders(broken, NOW + 120, send)).toEqual({ sent: 0, failed: 1 });
    expect(rows()).toEqual(["1 pending 0 2026-12-17 20:02"]);
    expect(await run(NOW + 180)).toEqual({ sent: 1, failed: 0 });
    expect(rows()).toEqual(["1 sent 0 2026-12-17 20:02", "2 pending 1 2026-12-18 20:02"]);
  });

  it("claims one at a time, so a run that is cut off leaves the others for the next minute", async () => {
    for (const text of ["a", "b", "c"]) await remind(text, "2026-12-17 20:02");
    answer = () => new Promise<SendResult>(() => {}); // the Worker is stopped in the middle of the first one
    void run(NOW + 120);
    await new Promise((r) => setTimeout(r, 20));
    expect(rows().map((r) => r.slice(2, 9))).toEqual(["sending", "pending", "pending"]);
    answer = () => ({ ok: true });
    expect(await run(NOW + 180)).toEqual({ sent: 2, failed: 0 });
    expect(pushed.map((p) => p.title)).toEqual(["a", "b", "c"]);
  });

  it("leaves the rest for the next minute when many are due", async () => {
    for (let i = 0; i < 12; i++) await remind(`r${i}`, "2026-12-17 20:02");
    expect((await run(NOW + 120)).sent).toBe(6);
    expect((await run(NOW + 180)).sent).toBe(6);
    expect(new Set(pushed.map((p) => p.title)).size).toBe(12);
  });

  it("keeps a person's newest devices, and moves a shared browser to whoever signed up last", async () => {
    for (let i = 0; i < 5; i++) await device(pavan, `d${i}`, NOW + i + 1);
    expect(t.rows("SELECT endpoint FROM push_subscriptions WHERE user_id = 1 ORDER BY id").map((r) => r.endpoint)).toEqual(["d1", "d2", "d3", "d4"]);
    expect(MAX_DEVICES).toBe(4);
    await device(amma, "d4", NOW + 9);
    expect(t.rows("SELECT user_id FROM push_subscriptions WHERE endpoint = 'd4'")).toEqual([{ user_id: amma.id }]);
    await removeSubscription(t.db, pavan.id, "d4"); // not theirs any more
    expect(t.rows("SELECT id FROM push_subscriptions WHERE endpoint = 'd4'")).toHaveLength(1);
  });

  it("cleans up old chat and usage at 03:00 IST only, and keeps facts", async () => {
    expect([ist("2026-12-18 03:00"), ist("2026-12-18 03:00") + 59, ist("2026-12-18 03:01"), ist("2026-12-18 02:59"), ist("2026-12-18 15:00")].map(isCleanupTime)).toEqual([true, true, false, false, false]);
    for (const [c, at] of [["old", NOW - 31 * 86400], ["new", NOW - 29 * 86400]] as const) {
      t.rows("INSERT INTO chat_messages (user_id, role, content, created_at) VALUES (1, 'user', ?1, ?2) RETURNING id", c, at);
    }
    for (const d of ["2026-09-17", "2026-09-18", "2026-12-17"]) t.rows("INSERT INTO usage_daily (user_id, day) VALUES (1, ?1) RETURNING day", d);
    t.rows("INSERT INTO notes (user_id, text, created_at, updated_at) VALUES (1, 'x', 0, 0) RETURNING id");
    await cleanUp(t.db, NOW);
    expect(t.rows("SELECT content FROM chat_messages")).toEqual([{ content: "new" }]);
    expect(t.rows("SELECT day FROM usage_daily")).toEqual([{ day: "2026-09-18" }, { day: "2026-12-17" }]);
    expect(t.rows("SELECT id FROM notes")).toHaveLength(1);
  });
});
