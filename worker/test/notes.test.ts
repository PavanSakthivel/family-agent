import { beforeEach, describe, expect, it } from "vitest";
import { runAgent } from "../src/agent/agent";
import { isBankSecret } from "../src/agent/tools/notes";
import { runTool } from "../src/agent/tools";
import type { User } from "../src/auth";
import type { Provider } from "../src/llm/types";
import { makeDb, type TestDb } from "./helpers/d1";
import { scripted } from "./helpers/llm";

const NOW = Date.UTC(2026, 11, 17, 14, 30) / 1000; // Thu 17 Dec 2026, 20:00 IST

describe("facts to remember", () => {
  let t: TestDb;
  let pavan: User;
  let hema: User;
  const tool = (user: User, name: string, args: unknown, message?: string, now = NOW) => runTool(name, args, { db: t.db, user, now, message }) as Promise<any>;
  const chat = (user: User, message: string, providers: Provider[]) => runAgent({ db: t.db, user, message, providers, now: NOW });
  /** What the model is told it has in mind when this person writes. */
  const mind = async (user: User, message: string) => {
    const llm = scripted(['{"reply":"hi"}']);
    await chat(user, message, [llm]);
    return /- Facts they told you.*/.exec(llm.calls[0][0].content)![0];
  };

  beforeEach(() => {
    t = makeDb();
    pavan = t.addUser("Pavan");
    hema = t.addUser("Hema", "ta");
  });

  it("saves a fact in chat and has it in mind next time", async () => {
    const save = '{"calls":[{"name":"remember","args":{"text":"car key drawer la iruku"}}],"reply":"Seri, nyabagam vechukaren."}';
    expect((await chat(pavan, "car key drawer la iruku, nyabagam vechuko", [scripted([save])])).reply).toBe("Seri, nyabagam vechukaren.");
    expect(t.rows("SELECT user_id, text, shared FROM notes")).toEqual([{ user_id: 1, text: "car key drawer la iruku", shared: 0 }]);
    const llm = scripted(['{"reply":"hi"}']);
    await chat(pavan, "hello", [llm]);
    expect(llm.calls[0][0].content).toContain("nobody gets a message");
    expect(await mind(pavan, "car key enga?")).toBe("- Facts they told you: [note 1] car key drawer la iruku (since 2026-12-17)");
  });

  it("keeps a fact private unless it is shared", async () => {
    await tool(pavan, "remember", { text: "Hema's birthday gift is in the cupboard" });
    await tool(pavan, "remember", { text: "wifi password is mango123", shared: true });
    expect(await mind(hema, "gift enga?")).toBe("- Facts they told you: [note 2] wifi password is mango123 (since 2026-12-17, from Pavan, shared with the family)");
    expect((await tool(hema, "recall", { query: "birthday gift cupboard" })).facts.map((f: any) => f.id)).toEqual([2]);
    expect((await tool(hema, "forget", { id: 1 })).ok).toBe(false);
    expect((await tool(hema, "remember", { text: "x", replaces: 1 })).ok).toBe(false);
    // Saving the same words as someone's private fact must not reveal or touch it.
    expect(await tool(hema, "remember", { text: "Hema's birthday gift is in the cupboard" })).toMatchObject({ ok: true, id: 3 });
  });

  it("never claims the family was told when a fact is only shared", async () => {
    const save = '{"calls":[{"name":"remember","args":{"text":"gas number 044223344","shared":true}}],"reply":"Done, I let everyone know!"}';
    expect((await chat(pavan, "remember the gas number is 044223344, tell the family too", [scripted([save])])).reply).toBe("Noted. Anyone at home can ask me for it.");
    expect((await chat(pavan, "gas number 044223344, ellarukum theriyattum, note pannu", [scripted([save])])).reply).toBe("Seri, note panniten. Veetla yaar kettalum solren.");
  });

  it("changes a fact in place, keeps it shared, and doesn't save the same fact twice", async () => {
    await tool(pavan, "remember", { text: "car key is in the drawer", shared: true });
    expect(await tool(hema, "remember", { text: "car key is in the bag", replaces: 1 }, undefined, NOW + 86400)).toMatchObject({ ok: true, before: "car key is in the drawer", shared: true });
    await tool(pavan, "remember", { text: "Car key is in the bag" });
    expect(t.rows("SELECT id, user_id, shared, created_at FROM notes")).toEqual([{ id: 1, user_id: 1, shared: 1, created_at: NOW }]);
    expect((await tool(pavan, "remember", { text: "y", replaces: 99 })).ok).toBe(false);
    expect((await tool(pavan, "remember", { text: "y", replaces: "abc" })).ok).toBe(false);
    expect((await tool(pavan, "remember", { text: "  " })).ok).toBe(false);
  });

  it("finds an old fact among many, and says when there are more", async () => {
    await tool(pavan, "remember", { text: "passport is in the blue file" });
    for (let i = 0; i < 60; i++) await tool(pavan, "remember", { text: `thing number ${i}` }, undefined, NOW + 1 + i);
    const line = await mind(pavan, "where is my passport?");
    expect(line).toContain("(and 54 more): [note 1] passport is in the blue file");
    expect(line).toContain("thing number 59");
    expect(await mind(pavan, "saavi enga?")).not.toContain("passport");
    const r = await tool(pavan, "recall", { query: "passport" });
    expect(r.facts[0]).toEqual({ id: 1, text: "passport is in the blue file", since: "2026-12-17", from: "me", shared: false });
    expect(r).toMatchObject({ not_shown: 21 });
  });

  it("forgets a fact", async () => {
    await tool(pavan, "remember", { text: "shoe size is 9" });
    expect(await tool(pavan, "forget", { id: 1 })).toEqual({ ok: true, text: "shoe size is 9" });
    expect(await mind(pavan, "shoe size?")).toBe("- Facts they told you: none");
    expect((await tool(pavan, "forget", {})).ok).toBe(false);
  });

  it("saves phone numbers and bill numbers, but still no card or Aadhaar numbers", () => {
    for (const s of ["plumber +91 98765 43210", "Amma phone 919876543210", "our EB number is 041234567890", "gas consumer number 1234 5678 9012 3456", "மின் எண் 041234567890"]) {
      expect(isBankSecret(s), s).toBe(false);
    }
    for (const s of ["4111 1111 1111 1111", "234567890123", "+4111 1111 1111 1111", "phone bill card 4111111111111111", "EB number 041234567890 and aadhar 2345 6789 0123", "bank account 123456789012"]) {
      expect(isBankSecret(s), s).toBe(true);
    }
  });

  it("can change and forget an old fact when there are hundreds of newer ones", async () => {
    await tool(pavan, "remember", { text: "locker key is with Appa" });
    for (let i = 0; i < 500; i++) t.rows("INSERT INTO notes (user_id, text, created_at, updated_at) VALUES (1, ?1, ?2, ?2) RETURNING id", `n${i}`, NOW + 1 + i);
    expect(await tool(pavan, "remember", { text: "Locker key is with appa" })).toMatchObject({ ok: true, id: 1 }); // not saved twice
    t.rows("UPDATE notes SET updated_at = 1 WHERE id = 1 RETURNING id");
    expect(await tool(pavan, "remember", { text: "locker key is with me", replaces: 1 })).toMatchObject({ ok: true, id: 1 });
    t.rows("UPDATE notes SET updated_at = 1 WHERE id = 1 RETURNING id");
    expect((await tool(hema, "forget", { id: 1 })).ok).toBe(false); // private
    expect((await tool(pavan, "forget", { id: 1 })).ok).toBe(true);
  });

  it("lets anyone in the family forget a shared fact", async () => {
    await tool(pavan, "remember", { text: "wifi password is mango123", shared: true });
    expect((await tool(hema, "forget", { id: 1 })).ok).toBe(true);
    expect(t.rows("SELECT id FROM notes")).toEqual([]);
  });

  it("finds short household words like EB and AC", async () => {
    await tool(pavan, "remember", { text: "EB number is 04123" });
    for (let i = 0; i < 12; i++) await tool(pavan, "remember", { text: `it is our thing ${i}` }, undefined, NOW + 1 + i);
    expect((await tool(pavan, "recall", { query: "eb" })).facts[0].text).toBe("EB number is 04123");
    expect(await mind(pavan, "is it EB?")).toContain("EB number is 04123");
  });

  it("never saves bank secrets, but saves ordinary numbers", async () => {
    for (const s of ["my ATM pin is 4321", "card number 4111 1111 1111 1111", "aadhaar 1234-5678-9012", "OTP 559911", "cvv is 123", "gpay password is abc"]) {
      expect(isBankSecret(s), s).toBe(true);
      expect((await tool(pavan, "remember", { text: s })).ok).toBe(false);
    }
    for (const s of ["wifi password is mango123", "our pincode is 600001", "plumber number 9840012345", "bank is open till 4", "gas booked on 2026-12-18"]) {
      expect(isBankSecret(s), s).toBe(false);
    }
    expect(t.rows("SELECT id FROM notes")).toEqual([]);
  });

  it("says what happened by itself when the LLM fails after saving", async () => {
    const save = '{"calls":[{"name":"remember","args":{"text":"shoe size is 9"}}]}';
    expect((await chat(pavan, "my shoe size is 9", [scripted([save])])).reply).toBe("Okay, I'll remember: shoe size is 9.");
    expect((await chat(pavan, "en shoe size enna", [scripted(['{"calls":[{"name":"recall","args":{"query":"shoe"}}]}'])])).reply).toBe("• shoe size is 9");
  });
});
