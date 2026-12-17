import { beforeEach, describe, expect, it } from "vitest";
import type { User } from "../src/auth";
import { parseAgentOutput, runAgent } from "../src/agent/agent";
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
    expect(res).toMatchObject({ provider: "prefilter", reply: "Added to groceries: milk, eggs." });
    expect(llm.calls).toHaveLength(0);
    expect(t.rows("SELECT list, text FROM list_items ORDER BY id")).toEqual([
      { list: "groceries", text: "milk" },
      { list: "groceries", text: "eggs" },
    ]);
  });

  it("spent 450 on vegetables -> one expense row in paise", async () => {
    const res = await chat(pavan, "spent 450 on vegetables");
    expect(res).toMatchObject({ provider: "prefilter", reply: "Logged ₹450 for vegetables." });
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
    expect(res.reply).toBe("மளிகை லிஸ்ட்-ல் சேர்த்தேன்: பால், முட்டை.");
    expect(t.rows("SELECT list, text FROM list_items ORDER BY id")).toEqual([
      { list: "groceries", text: "பால்" },
      { list: "groceries", text: "முட்டை" },
    ]);
  });

  it("காய்கறிக்கு 450 ரூபாய் செலவு -> one vegetables expense", async () => {
    const res = await chat(amma, "காய்கறிக்கு 450 ரூபாய் செலவு");
    expect(res.reply).toBe("₹450 செலவு பதிவு செய்தேன் (vegetables).");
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

  it("goes back to the model when a save fails, so it can ask", async () => {
    const llm = scripted([
      JSON.stringify({ calls: [{ name: "add_reminder", args: { text: "x", due_ist: "2026-12-18 10:00", for: "Paati" } }], reply: "Done!" }),
      '{"reply":"Who is Paati? I know Pavan and Amma."}',
    ]);
    const res = await chat(pavan, "remind paati at 10 tomorrow", [llm]);
    expect(res.reply).toBe("Who is Paati? I know Pavan and Amma.");
    expect(t.rows("SELECT id FROM reminders")).toHaveLength(0);
  });

  it("sends the last turns as history, so 'make it 7 instead' can update the same reminder", async () => {
    await chat(pavan, "remind me to call the plumber tomorrow 10am", [scripted([plumberCall("call the plumber")])]);
    const llm = scripted([
      JSON.stringify({ calls: [{ name: "update_reminder", args: { id: 1, due_ist: "2026-12-18 07:00" } }], reply: "Moved to 7 am." }),
    ]);
    await chat(pavan, "make it 7 instead", [llm]);
    const sent = llm.calls[0].slice(1).map((m) => [m.role, m.content]);
    const want = [
      ["user", "remind me to call the plumber tomorrow 10am"],
      ["assistant", '{"calls":[{"name":"add_reminder"'],
      ["user", 'TOOL_RESULTS [{"name":"add_reminder","result":{"ok":true'],
      ["assistant", '{"reply":"Saved"}'],
      ["user", "make it 7 instead"],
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
    await chat(amma, "add secret");
    const llm = scripted(['{"reply":"hi"}']);
    await chat(pavan, "hello", [llm]);
    const history = llm.calls[0].slice(1, -1).filter((m) => !m.content.startsWith("TOOL_RESULTS") && !m.content.startsWith('{"calls"'));
    expect(history).toHaveLength(10);
    expect(JSON.stringify(llm.calls[0])).not.toContain("secret");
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
    expect(res.reply).toBe("Groceries:\n• milk");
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
    expect(parseAgentOutput("{}")).toBeNull();
  });
});
