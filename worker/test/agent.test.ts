import { sayWhen } from "../src/agent/mind";
import { beforeEach, describe, expect, it } from "vitest";
import type { User } from "../src/auth";
import { parseAgentOutput, runAgent } from "../src/agent/agent";
import { confirm } from "../src/agent/confirm";
import { type ChatRow, historyToMessages } from "../src/agent/history";
import { AllProvidersFailed } from "../src/llm/router";
import type { Provider } from "../src/llm/types";
import { makeDb, type TestDb } from "./helpers/d1";
import { scripted } from "./helpers/llm";

const NOW = Date.UTC(2026, 11, 17, 14, 30) / 1000; // Thu 17 Dec 2026, 20:00 IST
const TOMORROW_10 = Date.UTC(2026, 11, 18, 4, 30) / 1000;

let t: TestDb;
let pavan: User;
let amma: User;

beforeEach(() => {
  t = makeDb();
  pavan = t.addUser("Pavan");
  amma = t.addUser("Amma", "ta");
});

const chat = (user: User, message: string, providers: Provider[] = []) =>
  runAgent({ db: t.db, user, message, providers, now: NOW, source: "pwa", routeOpts: { timeoutMs: 1000 } });

const plumberCall = (text: string) =>
  JSON.stringify({
    calls: [{ name: "add_reminder", args: { text, due_ist: "2026-12-18 10:00", for: "me" } }],
    reply: "Saved",
  });

describe("M2 done check: English", () => {
  it("remind me to call the plumber tomorrow 10am -> one reminder row", async () => {
    const llm = scripted([plumberCall("call the plumber")]);
    const res = await chat(pavan, "remind me to call the plumber tomorrow 10am", [llm]);
    expect(res.provider).toBe("fake");
    expect(res.actions).toHaveLength(1);
    expect(t.rows("SELECT created_by, recipient_id, text, due_at FROM reminders")).toEqual([
      { created_by: pavan.id, recipient_id: pavan.id, text: "call the plumber", due_at: TOMORROW_10 },
    ]);
    // The prompt told the model today's date in IST and the family names.
    const system = llm.calls[0][0].content;
    expect(system).toContain("Today is Thursday 2026-12-17");
    expect(system).toContain("Friday 2026-12-18");
    expect(system).toContain("Pavan, Amma");
  });

  it("add milk and eggs -> two grocery rows, no LLM call", async () => {
    const llm = scripted([]);
    const res = await chat(pavan, "add milk and eggs", [llm]);
    expect(res).toMatchObject({ provider: "prefilter", reply: "Okay, milk and eggs added to the groceries list." });
    expect(llm.calls).toHaveLength(0);
    expect(t.rows("SELECT list, text FROM list_items ORDER BY id")).toEqual([
      { list: "groceries", text: "milk" },
      { list: "groceries", text: "eggs" },
    ]);
  });

  it("spent 450 on vegetables -> one expense row in paise", async () => {
    const res = await chat(pavan, "spent 450 on vegetables");
    expect(res).toMatchObject({ provider: "prefilter", reply: "Noted, ₹450 for vegetables." });
    expect(t.rows("SELECT user_id, amount_paise, category FROM expenses")).toEqual([
      { user_id: pavan.id, amount_paise: 45000, category: "vegetables" },
    ]);
  });
});

describe("M2 done check: Tamil", () => {
  it("நாளை காலை 10 மணிக்கு பிளம்பரை அழைக்க நினைவூட்டு -> one reminder row", async () => {
    const llm = scripted([plumberCall("பிளம்பரை அழைக்க")]);
    await chat(amma, "நாளை காலை 10 மணிக்கு பிளம்பரை அழைக்க நினைவூட்டு", [llm]);
    expect(t.rows("SELECT recipient_id, text, due_at FROM reminders")).toEqual([
      { recipient_id: amma.id, text: "பிளம்பரை அழைக்க", due_at: TOMORROW_10 },
    ]);
  });

  it("பால் மற்றும் முட்டை சேர் -> two grocery rows, Tamil reply", async () => {
    const res = await chat(amma, "பால் மற்றும் முட்டை சேர்");
    expect(res.reply).toBe("சரி, பால், முட்டை லிஸ்ட்ல போட்டுட்டேன்.");
    expect(t.rows("SELECT list, text FROM list_items ORDER BY id")).toEqual([
      { list: "groceries", text: "பால்" },
      { list: "groceries", text: "முட்டை" },
    ]);
  });

  it("காய்கறிக்கு 450 ரூபாய் செலவு -> one vegetables expense", async () => {
    const res = await chat(amma, "காய்கறிக்கு 450 ரூபாய் செலவு");
    expect(res.reply).toBe("சரி, ₹450 செலவு குறிச்சுக்கிட்டேன் (vegetables).");
    expect(t.rows("SELECT amount_paise, category FROM expenses")).toEqual([{ amount_paise: 45000, category: "vegetables" }]);
  });

  it("free-form Tamil goes through the LLM and still saves the rows", async () => {
    const llm = scripted([
      JSON.stringify({
        calls: [
          { name: "add_item", args: { list: "groceries", items: ["பால்", "முட்டை"] } },
          { name: "add_expense", args: { amount_rupees: 450, category: "vegetables" } },
        ],
        reply: "சேர்த்தேன்!",
      }),
    ]);
    const res = await chat(amma, "பால் முட்டை வாங்கணும், காய்கறிக்கு 450 ஆச்சு", [llm]);
    expect(res.reply).toBe("சேர்த்தேன்!");
    expect(t.rows("SELECT COUNT(*) AS n FROM list_items")).toEqual([{ n: 2 }]);
    expect(t.rows("SELECT COUNT(*) AS n FROM expenses")).toEqual([{ n: 1 }]);
  });
});

describe("agent loop", () => {
  it("feeds read-tool results back for a second call before replying", async () => {
    await chat(pavan, "add milk and eggs");
    const llm = scripted([
      '```json\n{"calls":[{"name":"show_list","args":{"list":"groceries"}}]}\n```',
      '{"reply":"You need milk and eggs."}',
    ]);
    const res = await chat(pavan, "what do we need to buy?", [llm]);
    expect(res.reply).toBe("You need milk and eggs.");
    expect(llm.calls).toHaveLength(2);
    const second = llm.calls[1];
    expect(second[second.length - 1].content).toContain('"items":["milk","eggs"]');
  });

  it("runs the calls when the model sends calls and a guessed reply as two objects", async () => {
    await chat(pavan, "add milk");
    const llm = scripted(['{"calls":[{"name":"show_list","args":{}}]}{"reply":"You need rice."}', '{"reply":"You need milk."}']);
    expect((await chat(pavan, "what do we need to buy?", [llm])).reply).toBe("You need milk.");
  });

  it("reads arguments that the model put beside the tool name", async () => {
    const llm = scripted([
      '{"calls":[{"name":"add_item","args":{"items":["paal"]}},{"name":"add_expense","amount_rupees":14,"category":"groceries"}],"reply":"Done"}',
    ]);
    expect((await chat(pavan, "bought things", [llm])).reply).toBe("Done");
    expect(t.rows("SELECT amount_paise, category FROM expenses")).toEqual([{ amount_paise: 1400, category: "groceries" }]);
    expect(parseAgentOutput('{"name":"show_list","list":"chores","reply":"ok"}')).toEqual({
      calls: [{ name: "show_list", args: { list: "chores" } }],
      reply: "ok",
    });
  });

  it("asks again when the answer is not JSON, instead of showing garbage", async () => {
    const llm = scripted([
      "\u5CA8thought",
      '{"calls":[{"name":"add_item","args":{"items":["paal"]}}],"reply":"Added paal."}',
    ]);
    const res = await chat(pavan, "put paal there", [llm]);
    expect(res.reply).toBe("Added paal.");
    expect(llm.calls[1].at(-1)?.content).toContain("not a JSON object");
    expect(t.rows("SELECT text FROM list_items")).toEqual([{ text: "paal" }]);
  });

  it("asks again only once, then accepts plain text", async () => {
    const llm = scripted(["Hello there", "Hello again", "never used"]);
    expect((await chat(pavan, "how are you", [llm])).reply).toBe("Hello again");
    expect(llm.calls).toHaveLength(2);
  });

  it("never shows broken JSON to the person", async () => {
    expect((await chat(pavan, "hello", [scripted(['{"calls":[{"name"'])])).reply).toContain("Sorry");
  });

  it("goes back to the model when a save fails, so it can ask", async () => {
    const llm = scripted([
      JSON.stringify({ calls: [{ name: "add_reminder", args: { text: "x", due_ist: "2026-12-16 10:00" } }], reply: "Done!" }),
      '{"reply":"That time has passed."}',
    ]);
    const res = await chat(pavan, "remind me on the 16th at 10", [llm]);
    expect(res.reply).toBe("That time has passed.");
    expect(t.rows("SELECT id FROM reminders")).toHaveLength(0);
  });

  it("sends the last turns as history, so 'make it 7 instead' can update the same reminder", async () => {
    await chat(pavan, "remind me to call the plumber tomorrow 10am", [scripted([plumberCall("call the plumber")])]);
    const llm = scripted([
      JSON.stringify({ calls: [{ name: "update_reminder", args: { id: 1, due_ist: "2026-12-18 07:00" } }], reply: "Moved to 7 am." }),
    ]);
    await chat(pavan, "make it 7 am instead", [llm]);
    const sent = llm.calls[0].slice(1).map((m) => [m.role, m.content]);
    const want = [
      ["user", "remind me to call the plumber tomorrow 10am"],
      ["assistant", '{"calls":[{"name":"add_reminder"'],
      ["user", 'TOOL_RESULTS [{"name":"add_reminder","result":{"ok":true'],
      ["assistant", '{"reply":"Saved"}'],
      ["user", "make it 7 am instead"],
    ];
    expect(sent).toHaveLength(want.length);
    want.forEach(([role, prefix], i) => {
      expect(sent[i][0]).toBe(role);
      expect(sent[i][1].startsWith(prefix)).toBe(true);
    });
    expect(llm.calls[0][3].content).toContain('"id":1');
    expect(t.rows("SELECT id, due_at FROM reminders")).toEqual([{ id: 1, due_at: Date.UTC(2026, 11, 18, 1, 30) / 1000 }]);
  });

  it("keeps history private and to the last 10 user/assistant rows", async () => {
    for (let i = 0; i < 8; i++) await chat(pavan, `add item${i}`);
    const secret = '{"calls":[{"name":"add_reminder","args":{"text":"secret gift","due_ist":"2026-12-20 10:00","for":"me"}}],"reply":"Okay."}';
    await chat(amma, "remind me about the secret gift", [scripted([secret])]);
    expect(t.rows("SELECT text FROM reminders")).toEqual([{ text: "secret gift" }]);
    const llm = scripted(['{"reply":"hi"}']);
    await chat(pavan, "hello", [llm]);
    const history = llm.calls[0].slice(1, -1).filter((m) => !m.content.startsWith("TOOL_RESULTS") && !m.content.startsWith('{"calls"'));
    expect(history).toHaveLength(10);
    expect(JSON.stringify(llm.calls[0])).not.toContain("secret");
  });

  it("keeps this person's next reminders and the open lists in mind", async () => {
    await chat(pavan, "add milk and eggs");
    await chat(pavan, "bought milk");
    for (let i = 1; i <= 8; i++) {
      await chat(pavan, "remind me", [scripted([`{"calls":[{"name":"add_reminder","args":{"text":"task ${i}","due_ist":"2026-12-2${i} 10:00","for":"${i === 2 ? "Amma" : "me"}"}}],"reply":"Okay."}`])]);
    }
    const llm = scripted(['{"reply":"hi"}']);
    await chat(pavan, "hello", [llm]);
    const prompt = llm.calls[0][0].content;
    expect(prompt).toContain("Upcoming reminders (and 2 more): [id 1] task 1, Monday 21 Dec 10:00 AM; ");
    expect(prompt).toMatch(/\[id 2\] task 2, [^;]*\(for Amma\)/);
    expect(prompt).not.toContain("task 7");
    expect(prompt).toContain("- Open groceries: eggs\n- Open chores: none");
  });

  it("works out today and tomorrow for the model, in IST", () => {
    const at = (h: number, m = 0, d = 17) => Date.UTC(2026, 11, d, h, m) / 1000;
    const now = at(14, 30); // Thu 17 Dec, 20:00 IST
    expect(sayWhen(at(16, 30), now)).toBe("today 10:00 PM");
    expect(sayWhen(at(18, 30), now)).toBe("tomorrow 12:00 AM");
    expect(sayWhen(at(6, 35, 18), now)).toBe("tomorrow 12:05 PM");
    expect(sayWhen(at(3, 30, 21), now)).toBe("Monday 21 Dec 9:00 AM");
    expect(sayWhen(at(13, 0), now)).toBe("today 6:30 PM (already past)");
  });

  it("does not trust a reply written before an ambiguous or missed tick", async () => {
    await chat(pavan, "add toor dal and moong dal");
    const llm = scripted([
      '{"calls":[{"name":"tick_item","args":{"items":["dal"]}}],"reply":"Ticked off dal!"}',
      '{"reply":"Which dal: toor or moong?"}',
    ]);
    expect((await chat(pavan, "we have the dal now", [llm])).reply).toBe("Which dal: toor or moong?");
  });

  it("sends a quick tick that matches nothing on to the LLM", async () => {
    const llm = scripted(['{"reply":"Congratulations on the car!"}']);
    expect((await chat(pavan, "bought a new car", [llm])).reply).toBe("Congratulations on the car!");
  });

  it("does not confirm calls it never ran", async () => {
    const show = '{"calls":[{"name":"show_list","args":{}}]}';
    const late = scripted([show, show, '{"calls":[{"name":"add_item","args":{"items":["rice"]}}],"reply":"Added rice!"}']);
    expect((await chat(pavan, "hmm", [late])).reply).not.toContain("Added rice");

    const many = Array.from({ length: 12 }, (_, i) => ({ name: "add_item", args: { items: [`item${i}`] } }));
    const llm = scripted([JSON.stringify({ calls: many, reply: "Added all 12!" }), '{"reply":"Added 10, 2 left."}']);
    expect((await chat(pavan, "many things", [llm])).reply).toBe("Added 10, 2 left.");
    const sent = llm.calls[1];
    expect(JSON.parse(sent[sent.length - 2].content).calls).toHaveLength(10);
    expect(sent[sent.length - 1].content).toContain("2 more calls were NOT run");
  });

  it("saves nothing for a turn no LLM answered, so history keeps alternating", async () => {
    await expect(chat(pavan, "hello", [scripted([new Error("500")])])).rejects.toBeInstanceOf(AllProvidersFailed);
    expect(t.rows("SELECT id FROM chat_messages")).toHaveLength(0);
  });

  it("never starts history with an assistant message", () => {
    const rows: ChatRow[] = [
      { id: 1, role: "assistant", content: "old" },
      { id: 2, role: "user", content: "hi" },
      { id: 3, role: "assistant", content: "hello" },
    ];
    expect(historyToMessages(rows).map((m) => m.role)).toEqual(["user", "assistant"]);
    expect(historyToMessages(rows.slice(0, 1))).toEqual([]);
  });

  it("still replies when saving the chat history fails after a tool ran", async () => {
    const db = { prepare: (q: string) => t.db.prepare(q), batch: async () => Promise.reject(new Error("D1 down")) } as unknown as D1Database;
    const res = await runAgent({ db, user: pavan, message: "spent 450 on vegetables", providers: [], now: NOW });
    expect(res.reply).toBe("Noted, ₹450 for vegetables.");
  });

  it("shows who each reminder is for in Tamil", () => {
    const r = { ok: true as const, reminders: [{ text: "மருந்து", due_ist: "2026-12-18 10:00", for: "Appa" }] };
    expect(confirm("list_reminders", r, "ta")).toContain("(Appa)");
  });

  it("stores every turn with its provider and source", async () => {
    await chat(pavan, "remind me to call the plumber tomorrow 10am", [scripted([plumberCall("call the plumber")])]);
    expect(t.rows("SELECT role, provider, source FROM chat_messages ORDER BY id")).toEqual([
      { role: "user", provider: null, source: "pwa" },
      { role: "tool", provider: "fake", source: "pwa" },
      { role: "assistant", provider: "fake", source: "pwa" },
    ]);
    const tool = JSON.parse(t.rows<{ content: string }>("SELECT content FROM chat_messages WHERE role = 'tool'")[0].content);
    expect(tool[0].result.saved[0].id).toBe(1);
  });

  it("confirms a save itself if the LLM fails after the tool ran", async () => {
    const llm = scripted(['{"calls":[{"name":"show_list","args":{}}]}', new Error("429")]);
    await chat(pavan, "add milk");
    const res = await chat(pavan, "what's left to buy", [llm]);
    expect(res.provider).toBeNull();
    expect(res.reply).toBe("Still to buy:\n• milk");
  });

  it("throws AllProvidersFailed when nothing ran, and uses plain text replies as-is", async () => {
    await expect(chat(pavan, "hello", [scripted([new Error("500")])])).rejects.toBeInstanceOf(AllProvidersFailed);
    const res = await chat(pavan, "hello", [scripted(["Vanakkam! How can I help?"])]);
    expect(res.reply).toBe("Vanakkam! How can I help?");
  });
});

describe("parseAgentOutput", () => {
  it("reads calls, fenced JSON, text around JSON and string args", () => {
    expect(parseAgentOutput('{"reply":"hi"}')).toEqual({ calls: [], reply: "hi" });
    expect(parseAgentOutput('Sure! {"calls":[{"name":"show_list","arguments":"{\\"list\\":\\"chores\\"}"}]}')).toEqual({
      calls: [{ name: "show_list", args: { list: "chores" } }],
      reply: null,
    });
    expect(parseAgentOutput('{"name":"show_list","args":{}}')).toEqual({ calls: [{ name: "show_list", args: {} }], reply: null });
    expect(parseAgentOutput("just text")).toBeNull();
    expect(parseAgentOutput('{"calls":[{"name":"show_list","args":{}}]}{"reply":"a } b \\" {"}')).toEqual({
      calls: [{ name: "show_list", args: {} }],
      reply: 'a } b " {',
    });
    expect(parseAgentOutput('{"calls":[{"name"')).toBeNull();
    expect(parseAgentOutput("{}")).toBeNull();
  });
});

describe("changing a reminder's hour", () => {
  const update = (due_ist: string, reply: string) => JSON.stringify({ calls: [{ name: "update_reminder", args: { id: 1, due_ist } }], reply });
  const due = () => t.rows<{ due_at: number }>("SELECT due_at FROM reminders")[0].due_at;

  it("asks AM or PM even if the model guesses, then changes it on the answer", async () => {
    await chat(pavan, "remind me to call the plumber tomorrow 10am", [scripted([plumberCall("call the plumber")])]);
    const guess = scripted([update("2026-12-18 19:00", "Moved to 7 PM."), '{"reply":"7 AM or 7 PM?"}']);
    expect((await chat(pavan, "make it 7 instead", [guess])).reply).toBe("7 AM or 7 PM?");
    expect(due()).toBe(TOMORROW_10);

    expect((await chat(pavan, "am", [scripted([update("2026-12-18 07:00", "Moved to 7 AM.")])])).reply).toBe("Moved to 7 AM.");
    expect(due()).toBe(TOMORROW_10 - 3 * 3600);
  });

  it("does not ask when only the date changes", async () => {
    await chat(pavan, "remind me to call the plumber tomorrow 10am", [scripted([plumberCall("call the plumber")])]);
    const res = await chat(pavan, "make it 10 days later", [scripted([update("2026-12-28 10:00", "Moved.")])]);
    expect(res.reply).toBe("Moved.");
  });
});

describe("reply language", () => {
  it("follows the latest message, not the earlier ones", async () => {
    await chat(pavan, "பால் சேர்");
    const en = scripted(['{"calls":[{"name":"show_list","args":{}}]}', '{"reply":"You need பால்."}']);
    await chat(pavan, "what do we need", [en]);
    expect(en.calls[0][0].content).toContain("never Tamil script, because the latest message is in English letters");
    expect(en.calls[1][en.calls[1].length - 1].content).toContain("never Tamil script");
    const ta = scripted(['{"reply":"வணக்கம்"}']);
    await chat(pavan, "வணக்கம்", [ta]);
    expect(ta.calls[0][0].content).toContain("Write the reply in Tamil script");
  });
});
