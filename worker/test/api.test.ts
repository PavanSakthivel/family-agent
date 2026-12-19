import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/auth";
import type { Env } from "../src/env";
import worker from "../src/index";
import { makeDb } from "./helpers/d1";

const PAVAN = "p".repeat(32);
const HEMA = "h".repeat(32);
const SOON = Math.floor(Date.now() / 1000) + 3600;

async function setup() {
  const t = makeDb();
  t.addUser("Pavan", "en", await sha256Hex(PAVAN));
  t.addUser("Hema", "ta", await sha256Hex(HEMA));
  const env = { DB: t.db, ALLOWED_ORIGIN: "https://app.test" } as Env;
  const call = async (token: string, path: string, body?: unknown) => {
    const res = await worker.fetch(
      new Request(`https://worker.test${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { Authorization: `Bearer ${token}`, Origin: "https://app.test" },
        body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
      }),
      env,
    );
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
  };
  const remind = (by: number, to: number, text: string, series: number | null = null) =>
    t.rows<{ id: number }>("INSERT INTO reminders (created_by, recipient_id, text, due_at, series_id, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0) RETURNING id", by, to, text, SOON, series)[0].id;
  return { ...t, call, remind };
}

describe("the app's own routes", () => {
  it("need a login, every one of them", async () => {
    const { call } = await setup();
    for (const path of ["/api/me", "/api/history", "/api/lists", "/api/reminders"]) expect((await call("x".repeat(32), path)).status).toBe(401);
    for (const path of ["/api/lists/items", "/api/lists/items/1", "/api/reminders/1/cancel"]) expect((await call("x".repeat(32), path, {})).status).toBe(401);
  });

  it("say who is signed in, readable by the app and never saved by the browser", async () => {
    const { call } = await setup();
    const res = await call(HEMA, "/api/me");
    expect(res.body).toEqual({ name: "Hema", lang: "ta" });
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("https://app.test");
  });

  it("answer 404 for an unknown path or the wrong method", async () => {
    const { call } = await setup();
    for (const path of ["/api/me/x", "/api/lists/nope", "/api/reminders/1/cancel"]) expect((await call(PAVAN, path)).status).toBe(404);
    expect((await call(PAVAN, "/api/me", {})).status).toBe(404);
  });

  it("show a person's latest 50 messages, oldest first, without tool rows or anyone else's", async () => {
    const { call, rows } = await setup();
    for (let i = 1; i <= 60; i++) rows("INSERT INTO chat_messages (user_id, role, content, created_at) VALUES (1, ?1, ?2, ?3) RETURNING id", i % 2 ? "user" : "assistant", `m${i}`, i);
    rows("INSERT INTO chat_messages (user_id, role, content, created_at) VALUES (1, 'tool', '[]', 61), (2, 'user', 'secret', 62) RETURNING id");
    const { messages } = (await call(PAVAN, "/api/history")).body;
    expect(messages.map((m: any) => m.text)).toEqual(Array.from({ length: 50 }, (_, i) => `m${i + 11}`));
    expect(messages[0]).toEqual({ id: 11, role: "user", text: "m11", at: 11 });
  });

  it("add, tick and untick list items that the whole family sees", async () => {
    const { call } = await setup();
    expect((await call(PAVAN, "/api/lists/items", { list: "groceries", items: ["milk", "eggs"] })).body).toEqual({ added: ["milk", "eggs"], already_on_list: [] });
    expect((await call(HEMA, "/api/lists/items", { list: "groceries", items: ["Milk"] })).body).toEqual({ added: [], already_on_list: ["Milk"] });
    const lists = async () => (await call(HEMA, "/api/lists")).body.lists;
    const [milk, eggs] = (await lists()).groceries;
    expect([milk.text, eggs.text]).toEqual(["milk", "eggs"]);
    expect((await call(HEMA, `/api/lists/items/${milk.id}`, { done: true })).status).toBe(200);
    expect(await lists()).toEqual({ groceries: [eggs], chores: [] });
    await call(HEMA, `/api/lists/items/${milk.id}`, { done: false });
    expect((await lists()).groceries).toEqual([milk, eggs]);
  });

  it("show the newest 500 open items, oldest first", async () => {
    const { call, rows } = await setup();
    rows("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 510) INSERT INTO list_items (list, text, created_at) SELECT 'chores', 'c' || i, 0 FROM n RETURNING id");
    const { chores } = (await call(PAVAN, "/api/lists")).body.lists;
    expect([chores.length, chores[0].text, chores.at(-1).text]).toEqual([500, "c11", "c510"]);
  });

  it("refuse list changes that make no sense", async () => {
    const { call } = await setup();
    for (const bad of [{}, { list: "cars", items: ["x"] }, { list: "groceries" }, { list: "groceries", items: [" "] }, "not json", "null"]) expect((await call(PAVAN, "/api/lists/items", bad)).status).toBe(400);
    const many = Array.from({ length: 21 }, (_, i) => `thing ${i}`);
    expect((await call(PAVAN, "/api/lists/items", { list: "groceries", items: many })).status).toBe(400);
    expect((await call(PAVAN, "/api/lists/items", { list: "groceries", items: many.slice(1) })).body.added).toHaveLength(20);
    expect((await call(PAVAN, "/api/lists/items/1", { done: "yes" })).status).toBe(400);
    expect((await call(PAVAN, "/api/lists/items/999", { done: true })).status).toBe(404);
    expect((await call(PAVAN, "/api/lists/items", "x".repeat(20_000))).status).toBe(413);
  });

  it("show reminders for me and those I set for others, and nobody else's", async () => {
    const { call, rows, remind } = await setup();
    const series = rows<{ id: number }>("INSERT INTO reminder_series (created_by, recipient_id, text, first_due_at, repeat_unit, repeat_every, created_at) VALUES (1, 2, 'tablet', ?1, 'day', 2, 0) RETURNING id", SOON)[0].id;
    const own = remind(1, 1, "own");
    const forHema = remind(1, 2, "tablet", series);
    remind(2, 2, "private to Hema");
    expect((await call(PAVAN, "/api/reminders")).body.reminders).toEqual([
      { id: own, text: "own", due_at: SOON, for: null, from: null, repeat: null },
      { id: forHema, text: "tablet", due_at: SOON, for: "Hema", from: null, repeat: { unit: "day", every: 2 } },
    ]);
    const hers = (await call(HEMA, "/api/reminders")).body.reminders;
    expect(hers.map((r: any) => [r.text, r.for, r.from])).toEqual([["tablet", null, "Pavan"], ["private to Hema", null, null]]);
  });

  it("tell the person who set a reminder for someone else whether it went out, for 3 days", async () => {
    const { call, rows } = await setup();
    const now = Math.floor(Date.now() / 1000);
    const add = (by: number, to: number, text: string, status: string, due: number) =>
      rows("INSERT INTO reminders (created_by, recipient_id, text, status, due_at, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 0) RETURNING id", by, to, text, status, due);
    add(1, 2, "tablet", "sent", now - 7200);
    add(1, 2, "door", "failed", now - 3600);
    add(1, 2, "dropped", "cancelled", now - 60);
    add(1, 2, "old", "sent", now - 4 * 86400);
    add(1, 1, "my own", "sent", now - 60);
    add(2, 1, "hers", "sent", now - 60);
    const recent = async (who: string) => (await call(who, "/api/reminders")).body.recent.map((r: any) => [r.text, r.status, r.for]);
    expect(await recent(PAVAN)).toEqual([["door", "failed", "Hema"], ["tablet", "sent", "Hema"]]);
    expect(await recent(HEMA)).toEqual([["hers", "sent", "Pavan"]]);
  });

  it("cancel a reminder only for someone it belongs to", async () => {
    const { call, rows, remind } = await setup();
    const id = remind(2, 2, "private to Hema");
    expect((await call(PAVAN, `/api/reminders/${id}/cancel`, {})).status).toBe(404);
    expect(rows("SELECT status FROM reminders")).toEqual([{ status: "pending" }]);
    expect((await call(HEMA, `/api/reminders/${id}/cancel`, {})).status).toBe(200);
    expect(rows("SELECT status FROM reminders")).toEqual([{ status: "cancelled" }]);
    expect((await call(HEMA, `/api/reminders/${id}/cancel`, {})).status).toBe(404);
  });
});
