import { beforeEach, describe, expect, it, vi } from "vitest";
import type { User } from "../src/auth";
import { languageSource, replyLanguage, runAgent } from "../src/agent/agent";
import { loadFamily, namedInMessage } from "../src/agent/people";
import { isOneToContact } from "../src/agent/tools/reminders";
import { prefilter } from "../src/agent/prefilter";
import type { Provider } from "../src/llm/types";
import { makeDb, type TestDb } from "./helpers/d1";
import { scripted } from "./helpers/llm";

const NOW = Date.UTC(2026, 11, 17, 14, 30) / 1000; // Thu 17 Dec 2026, 20:00 IST
const add = (items: string[], list = "groceries") => ({ tool: "add_item", args: { list, items } });
const tick = (...items: string[]) => ({ tool: "tick_item", args: { list: "groceries", items } });
const show = (list: string) => ({ tool: "show_list", args: { list } });
const spent = (amount_rupees: number, category: string) => ({ tool: "add_expense", args: { amount_rupees, category } });

describe("prefilter: Tanglish", () => {
  it.each([
    ["milk add pannu", add(["milk"])],
    ["milk um egg um add pannu", add(["milk", "egg"])],
    ["Milk, bread and toor dal add pannunga", add(["Milk", "bread", "toor dal"])],
    ["add milk pannu", add(["milk"])],
    ["milk grocery list la add pannidu", add(["milk"])],
    ["grocery list la milk add pannu", add(["milk"])],
    ["list la paal serthudu", add(["paal"])],
    ["terrace cleaning chores la add pannu", add(["terrace cleaning"], "chores")],
    ["grocery list kaattu", show("groceries")],
    ["grocery list la enna iruku?", show("groceries")],
    ["chores list sollu", show("chores")],
    ["milk vaangiten", tick("milk")],
    ["milk um egg um vangiyachu", tick("milk", "egg")],
    ["vegetables ku 450 selavu", spent(450, "vegetables")],
    ["kaikari ku 450 rs selavu aachu", spent(450, "kaikari")],
    ["petrolku 500 selavu pannen", spent(500, "petrol")],
    ["450 rupees kaikari ku selavu", spent(450, "kaikari")],
  ])("%s", (msg, want) => {
    expect(prefilter(msg)).toEqual(want);
  });

  it.each([
    "naalaiku kaalaila 10 maniku plumber ku call panna remind pannu",
    "add pannu milk",
    "adha add pannu",
    "amma milk add pannu",
    "milk add panna vendam",
    "milk add pannitiya?",
    "naalaiku milk vaanganum add pannu",
    "paalum muttaiyum add pannu",
    "450 add pannu",
    "xyz ku 450 selavu",
    "petrol ku 500 selavu pannala",
    "add milk grocery list la",
  ])("leaves %s to the LLM", (msg) => {
    expect(prefilter(msg)).toBeNull();
  });

  it("does not mistake English for Tanglish", () => {
    for (const m of ["add milk and eggs", "add panneer", "show groceries", "spent 450 on vegetables", "bought milk", "what is on my list for today"]) {
      expect(replyLanguage(m)).toBe("en");
    }
    expect(replyLanguage("milk add pannu")).toBe("tanglish");
    for (const m of ["thanks da", "ok pa", "good night ma!"]) expect(replyLanguage(m)).toBe("tanglish");
    for (const m of ["good morning", "thanks", "I miss my ma", "add milk for pa"]) expect(replyLanguage(m)).toBe("en");
    expect(replyLanguage("பால் சேர்")).toBe("ta");
  });
});

describe("M2 done check: Tanglish", () => {
  let t: TestDb;
  let pavan: User;
  beforeEach(() => {
    t = makeDb();
    pavan = t.addUser("Pavan");
  });
  const chat = (message: string, providers: Provider[] = []) =>
    runAgent({ db: t.db, user: pavan, message, providers, now: NOW, routeOpts: { timeoutMs: 1000 } });

  it("saves list items and expenses without the LLM, and replies in Tanglish", async () => {
    expect((await chat("milk um egg um add pannu")).reply).toBe("Seri, milk, egg list la potuten.");
    expect((await chat("kaikari ku 450 selavu")).reply).toBe("Seri, vegetables ku ₹450 note panniten.");
    expect(t.rows("SELECT text FROM list_items ORDER BY id")).toEqual([{ text: "milk" }, { text: "egg" }]);
    expect(t.rows("SELECT amount_paise, category FROM expenses")).toEqual([{ amount_paise: 45000, category: "vegetables" }]);
  });

  it("sends a reminder to the LLM with Tanglish guidance, and saves the row", async () => {
    const llm = scripted([
      '{"calls":[{"name":"add_reminder","args":{"text":"plumber ku call pannanum","due_ist":"2026-12-18 10:00","for":"enaku"}}],"reply":"Seri, naalaiku 10 maniku remind panren."}',
    ]);
    const res = await chat("naalaiku kaalaila 10 maniku plumber ku call panna remind pannu", [llm]);
    expect(res.reply).toContain("Seri");
    expect(llm.calls[0][0].content).toContain("naalaiku/nalaiku = tomorrow");
    expect(t.rows("SELECT recipient_id, due_at FROM reminders")).toEqual([{ recipient_id: pavan.id, due_at: Date.UTC(2026, 11, 18, 4, 30) / 1000 }]);
  });

  it("tells the model to answer English in plain English after a Tanglish chat", async () => {
    const llm = scripted(['{"reply":"Seri."}', '{"reply":"Okay."}', '{"reply":"Okay."}', '{"reply":"Seri."}']);
    for (const m of ["enna panra", "remind me to pay the electricity bill tomorrow at 6pm", "pm", "Ipo than elunthen"]) await chat(m, [llm]);
    const rules = llm.calls.map((c) => c[0].content);
    expect(rules[1]).toContain("write the reply in plain English");
    expect(rules[2]).toContain("write the reply in plain English"); // "pm" follows the English message
    for (const i of [0, 3]) expect(rules[i]).not.toContain("write the reply in plain English");
  });

  it("tells the model that calling Amma is not a reminder for Amma", async () => {
    const llm = scripted(['{"reply":"Seri."}']);
    await chat("amma ku call panna remind pannu", [llm]);
    expect(llm.calls[0][0].content).toContain("Someone named only in what has to be done is not who it is for");
  });

  it("saves 'amma ku call panna' for the person writing, even when the model says it is for Amma", async () => {
    const call = (text: string) => `{"calls":[{"name":"add_reminder","args":{"text":"${text}","due_ist":"2026-12-18 16:00","for":"Amma"}}],"reply":"Amma ku remind pannuren."}`;
    const me = '{"reply":"Seri, ungaluku remind pannuren."}';
    t.rows("INSERT INTO users (name, token_hash, lang, created_at) VALUES ('Amma', 'h-amma', 'ta', 0) RETURNING id");
    const said = await chat("naalaiku 4 pm ku amma ku call panna remind pannu", [scripted([call("call panna"), me])]);
    expect(said.reply).toBe("Seri, ungaluku remind pannuren.");
    await chat("ammaku phone pannanum, naalaiku 4 pm ku remind pannu", [scripted([call("amma ku phone"), me])]);
    await chat("amma ku naalaiku 4 pm ku marundhu saapida remind pannu", [scripted([call("marundhu saapida")])]);
    await chat("amma ku naalaiku 5 pm ku call panna remind pannu", [scripted([call("call panna").replace("16:00", "17:00"), me])]);
    await chat("amma ku naalaiku kaalaila 4 maniku doctor ku call panna remind pannu", [scripted([call("doctor ku call panna")])]);
    expect(t.rows("SELECT u.name, r.text FROM reminders r JOIN users u ON u.id = r.recipient_id ORDER BY r.id")).toEqual([
      { name: "Pavan", text: "Amma ku call panna" },
      { name: "Pavan", text: "amma ku phone" },
      { name: "Amma", text: "marundhu saapida" },
      { name: "Pavan", text: "Amma ku call panna" },
      { name: "Amma", text: "doctor ku call panna" },
    ]);
  });

  it("never says something was bought when it was only added to the list", async () => {
    const wrong = '{"calls":[{"name":"add_item","args":{"list":"groceries","items":["paal 2 packet"]}}],"reply":"Paal 2 packet vaangiten."}';
    expect((await chat("paal 2 packet vanganum", [scripted([wrong])])).reply).toBe("Seri, paal 2 packet list la potuten.");
    expect((await runAgent({ db: t.db, user: pavan, message: "thayir 1 kilo vanganum", providers: [scripted([wrong.replaceAll("paal 2 packet", "thayir 1 kilo")])], now: NOW, source: "voice" })).speech?.text).toBe("சரி, தயிர் 1 கிலோ லிஸ்ட்ல போட்டுட்டேன்.");
  });

  it("knows 'amma ku call panna' is for the person writing when the model answers with Amma's real name", async () => {
    t.rows("INSERT INTO users (name, token_hash, called, created_at) VALUES ('Hema', 'h-hema', 'Amma', 0) RETURNING id");
    const call = (text: string, due = "16:00") => `{"calls":[{"name":"add_reminder","args":{"text":"${text}","due_ist":"2026-12-18 ${due}","for":"Hema"}}],"reply":"Seri."}`;
    const me = '{"reply":"Seri, ungaluku remind pannuren."}';
    await chat("amma ku naalaiku 4 pm ku call panna remind pannu", [scripted([call("call panna"), me])]);
    await chat("mom ku naalaiku 5 pm ku call panna remind pannu", [scripted([call("Hema ku call panna", "17:00"), me])]);
    await chat("amma ku naalaiku 4 pm ku marundhu saapida remind pannu", [scripted([call("marundhu saapida")])]);
    expect(t.rows("SELECT u.name, r.text FROM reminders r JOIN users u ON u.id = r.recipient_id ORDER BY r.id")).toEqual([
      { name: "Pavan", text: "Amma ku call panna" },
      { name: "Pavan", text: "Hema ku call panna" },
      { name: "Hema", text: "marundhu saapida" },
    ]);
  });

  it("doesn't take a spoken 'um' or the city LA for Tanglish", () => {
    for (const m of ["um remind me to buy milk", "Um, what is on my list?", "remind me to, um, call the plumber", "remind me to call the plumber um tomorrow", "call the LA office", "I will be in la on Friday", "Call la office tomorrow", "Visit la next week", "In la now"]) {
      expect(replyLanguage(m), m).toBe("en");
    }
    for (const m of ["milk um egg um", "paal um", "office la meeting", "my phone la charge", "milk um egg um to my list", "fridge la milk", "Office la meeting", "AC la water", "TV 2 la"]) expect(replyLanguage(m), m).toBe("tanglish");
    expect(prefilter("add milk um bread to my list")).toBeNull(); // not one item called "milk um bread"
  });

  it("doesn't keep a voice answer waiting for the spoken version", async () => {
    vi.useFakeTimers();
    try {
      let asked = 0;
      const slow: Provider = { name: "slow", complete: () => (asked++ === 0 ? Promise.resolve('{"reply":"Onnum illa, free ah iru."}') : new Promise<string>(() => {})) };
      let done: Awaited<ReturnType<typeof runAgent>> | null = null;
      void runAgent({ db: t.db, user: pavan, message: "naalaiku enna plan", providers: [slow, slow, slow], now: NOW, source: "voice" }).then((r) => (done = r));
      await vi.advanceTimersByTimeAsync(9_500);
      expect(asked).toBeGreaterThan(1);
      expect(done).toMatchObject({ reply: "Onnum illa, free ah iru.", speech: { text: "Onnum illa, free ah iru." } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("understands 'ammavuku' and 'hemavukku' as Amma and Hema", async () => {
    t.rows("INSERT INTO users (name, token_hash, called, created_at) VALUES ('Hema', 'h-hema', 'Amma', 0), ('Dhruv', 'h-d', NULL, 0) RETURNING id");
    const family = await loadFamily(t.db);
    for (const [m, who] of [["ammavuku naalaiku marundhu", "amma"], ["hemavukku remind pannu", "hema"], ["hemaku remind pannu", "hema"], ["dhruvku remind pannu", "dhruv"], ["dhruvukku remind pannu", "dhruv"]]) {
      expect(namedInMessage(m, family, pavan), m).toBe(who);
    }
    expect(isOneToContact("ammavuku naalaiku 4 pm ku call panna remind pannu", "Amma")).toBe(true);
  });

  it("tells the model that the writer, not Amma, gets the reminder to call Amma", async () => {
    const call = '{"calls":[{"name":"add_reminder","args":{"text":"call panna","due_ist":"2026-12-18 16:00","for":"Amma"}}],"reply":"Amma ku nyabagam paduthuren."}';
    const llm = scripted([call, '{"reply":"Seri, Amma ku call panna ungaluku nyabagam paduthuren."}']);
    expect((await chat("naalaiku 4 pm ku amma ku call panna remind pannu", [llm])).reply).toContain("ungaluku");
    expect(llm.calls[1].at(-1)?.content).toContain("the person writing gets this reminder, and Amma gets nothing");
  });

  it("never loses Amma from a reminder, whether or not they have a login", async () => {
    const call = (text: string, who = "me") => `{"calls":[{"name":"add_reminder","args":{"text":"${text}","due_ist":"2026-12-18 21:00","for":"${who}"}}],"reply":"Seri."}`;
    const told = '{"reply":"Seri, Amma ku solla ungaluku nyabagam paduthuren."}';
    const medicine = "amma ku naalaiku 9 pm ku marundhu saapida remind pannu";
    for (const who of ["me", "Amma"]) expect((await chat(medicine, [scripted([call("marundhu saapida", who).replace("21:00", who === "me" ? "21:00" : "21:30"), told])])).reply).toContain("Amma ku solla");
    await chat("ammaku marundhu vaanganum, naalaiku 9 pm ku remind pannu", [scripted([call("amma ku marundhu vaanganum")])]);
    await chat("plumber ku call panna naalaiku 9 pm ku remind pannu", [scripted([call("plumber ku call panna")])]);

    t.rows("INSERT INTO users (name, token_hash, called, created_at) VALUES ('Hema', 'h-hema', 'Amma', 0) RETURNING id");
    const llm = scripted([call("marundhu saapida"), call("marundhu saapida", "Amma")]);
    await chat(medicine, [llm]);
    expect(llm.calls[0][0].content).toContain("Hema (Pavan calls them Amma)");
    expect(llm.calls[1].at(-1)?.content).toContain('use \\\"for\\\": \\\"Hema\\\"');
    expect(t.rows("SELECT u.name, r.text FROM reminders r JOIN users u ON u.id = r.recipient_id ORDER BY r.id")).toEqual([
      { name: "Pavan", text: "Amma: marundhu saapida" },
      { name: "Pavan", text: "Amma: marundhu saapida" },
      { name: "Pavan", text: "amma ku marundhu vaanganum" },
      { name: "Pavan", text: "plumber ku call panna" },
      { name: "Hema", text: "marundhu saapida" },
    ]);
  });

  it("says plainly that there are no reminders", async () => {
    const llm = scripted(['{"calls":[{"name":"list_reminders","args":{}}]}', '{"reply":"never used"}']);
    expect((await chat("enna reminder iruku", [llm])).reply).toBe("Ungaluku ippo reminder edhuvum illa.");
    expect(llm.calls).toHaveLength(1);
  });

  it("asks for Tamil script when a spoken Tanglish reply comes without it", async () => {
    const voice = (replies: string[], source = "voice") => {
      const llm = scripted(replies);
      return runAgent({ db: t.db, user: pavan, message: "car key enga?", providers: [llm], now: NOW, source, routeOpts: { timeoutMs: 1000 } }).then((r) => ({ ...r, calls: llm.calls.length }));
    };
    const reply = '{"reply":"Car key unga bag la iruku."}';
    expect(await voice([reply, "கார் கீ உங்க பேக்ல இருக்கு."])).toMatchObject({ calls: 2, reply: "Car key unga bag la iruku.", speech: { text: "கார் கீ உங்க பேக்ல இருக்கு.", lang: "ta-IN" } });
    for (const bad of ["Car key bag la", '{"speech":"கார்"}']) {
      expect((await voice([reply, bad])).speech).toEqual({ text: "Car key unga bag la iruku.", lang: "ta-IN" });
    }
    expect((await voice([reply])).speech?.lang).toBe("ta-IN"); // the second call failed: still a reply
    expect((await voice(['{"reply":"Bag la iruku.","speech":"பேக்ல இருக்கு."}'])).calls).toBe(1);
    expect(await voice([reply], "pwa")).toMatchObject({ calls: 1 });
    for (const m of ["car key enga?", "yaaru vandhaanga", "eppadi irukeenga"]) expect(replyLanguage(m)).toBe("tanglish");
  });

  it("speaks an English reply in English, even when the model adds Tamil script", async () => {
    const llm = scripted(['{"reply":"Your car key is in your bag.","speech":"உங்க கார் கீ பேக்ல இருக்கு."}']);
    const r = await runAgent({ db: t.db, user: pavan, message: "where is my car key", providers: [llm], now: NOW, source: "voice" });
    expect(r.speech).toEqual({ text: "Your car key is in your bag.", lang: "en-IN" });
  });

  it("gives short answers the language of the message before them", () => {
    const earlier = ["plumber ku call panna remind pannu", "make it 7 instead", "ok"];
    for (const m of ["pm", "PM", "7", "7 pm", "7:30 a.m.", "yes", "ok!"]) expect(languageSource(m, earlier)).toBe("make it 7 instead");
    for (const m of ["seri", "Ipo than elunthen", "milk", "பால்"]) expect(languageSource(m, earlier)).toBe(m);
    expect(languageSource("pm", [])).toBe("pm");
  });

  it("tells the model to answer Tanglish in Tanglish, on every call", async () => {
    const llm = scripted(['{"calls":[{"name":"expense_summary","args":{}}]}', '{"reply":"Selavu edhuvum illa."}', '{"reply":"Hi!"}']);
    await chat("indha maasam evlo selavu aachu", [llm]);
    await chat("hello there", [llm]);
    expect(llm.calls[0][0].content).toContain("write the reply in Tanglish too");
    expect(llm.calls[0][0].content).toContain("address the person respectfully");
    expect(llm.calls[1].at(-1)?.content).toContain("write the reply in Tanglish too");
    expect(llm.calls[2][0].content).not.toContain("write the reply in Tanglish too");
  });

  it("lets the LLM match another spelling when a tick misses", async () => {
    await chat("milk add pannu");
    const llm = scripted([
      '{"calls":[{"name":"tick_item","args":{"items":["paal"]}}],"reply":"Ok!"}',
      '{"calls":[{"name":"tick_item","args":{"items":["milk"]}}],"reply":"Milk tick panniten."}',
    ]);
    expect((await chat("paal vaangiten", [llm])).reply).toBe("Milk tick panniten.");
    const sent = llm.calls[1];
    expect(sent[sent.length - 1].content).toContain('"still_on_list":["milk"]');
    expect(t.rows("SELECT done FROM list_items")).toEqual([{ done: 1 }]);
  });
});

describe("Tanglish spelling variants", () => {
  it.each(["ippo dhaan vandhen", "ipo than elunthen", "naan ezhundhen", "parcel vanthuchu da", "parcel vandhuchu", "saadham waste agidum", "engalke venum nu soltanga", "engaluku venum nu sollitaanga"])(
    "%s is Tanglish and goes to the LLM",
    (m) => {
      expect(replyLanguage(m)).toBe("tanglish");
      expect(prefilter(m)).toBeNull();
    },
  );
});

describe("voice replies", () => {
  let t: TestDb;
  let pavan: User;
  beforeEach(() => {
    t = makeDb();
    pavan = t.addUser("Pavan");
  });
  const say = (message: string, replies: (string | Error)[] = [], source = "voice") => {
    const llm = scripted(replies);
    return { llm, res: runAgent({ db: t.db, user: pavan, message, providers: [llm], now: NOW, source, routeOpts: { timeoutMs: 1000 } }) };
  };

  it("shows Tanglish but speaks Tamil script", async () => {
    const { llm, res } = say("parcel vanthucha da", ['{"reply":"Innum varala.","speech":"இன்னும் வரல."}']);
    expect(await res).toMatchObject({ reply: "Innum varala.", speech: { text: "இன்னும் வரல.", lang: "ta-IN" } });
    expect(llm.calls[0][0].content).toContain('also add "speech"');
    expect(t.rows("SELECT content FROM chat_messages WHERE role = 'assistant'")).toEqual([{ content: "Innum varala." }]);
  });

  it("speaks quick commands and failed-LLM confirmations in Tamil script too", async () => {
    expect((await say("milk add pannu").res).speech).toEqual({ text: "சரி, மில்க் லிஸ்ட்ல போட்டுட்டேன்.", lang: "ta-IN" });
    const { res } = say("enna vaanganum", ['{"calls":[{"name":"show_list","args":{}}]}', new Error("429")]);
    expect((await res).speech?.text).toBe("இன்னும் வாங்க வேண்டியது:\n• மில்க்");
  });

  it("says known items and categories in Tamil script, and shows them as typed", async () => {
    expect(await say("paal um vengayam um add pannu").res).toMatchObject({
      provider: "prefilter",
      reply: "Seri, paal, vengayam list la potuten.",
      speech: { text: "சரி, பால், வெங்காயம் லிஸ்ட்ல போட்டுட்டேன்." },
    });
    expect((await say("kaikari ku 450 selavu").res).speech?.text).toContain("(காய்கறி)");
    expect(t.rows("SELECT text FROM list_items ORDER BY id")).toEqual([{ text: "paal" }, { text: "vengayam" }]);
  });

  it("lets the LLM handle a voice message with an item it can't say, but not a typed one", async () => {
    const add = '{"calls":[{"name":"add_item","args":{"items":["murungakkai"]}}],"reply":"Add panniten.","speech":"முருங்கைக்காய் சேர்த்துட்டேன்."}';
    expect(await say("murungakkai add pannu", [add]).res).toMatchObject({ provider: "fake", speech: { text: "முருங்கைக்காய் சேர்த்துட்டேன்." } });
    expect((await say("avarakkai add pannu", [], "pwa").res).provider).toBe("prefilter");
    const list = '{"reply":"Murungakkai, avarakkai.","speech":"முருங்கைக்காய், அவரைக்காய்."}';
    expect((await say("grocery list kaattu", [list]).res).speech?.text).toBe("முருங்கைக்காய், அவரைக்காய்.");
    expect(t.rows("SELECT COUNT(*) AS n FROM list_items")).toEqual([{ n: 2 }]);
  });

  it("uses an English voice for English, and a Tamil voice if the model forgets speech", async () => {
    expect((await say("add eggs").res).speech).toEqual({ text: "Okay, eggs added to the groceries list.", lang: "en-IN" });
    expect((await say("hello", ['{"reply":"Hi Pavan!"}']).res).speech).toEqual({ text: "Hi Pavan!", lang: "en-IN" });
    // Tanglish we don't recognise still gets the Tamil voice, because the model wrote a spoken version.
    expect((await say("nalla iruken", ['{"reply":"Super da!","speech":"சூப்பர் டா!"}']).res).speech).toEqual({ text: "சூப்பர் டா!", lang: "ta-IN" });
    expect((await say("enna panra", ['{"reply":"Enna venum sollunga"}']).res).speech).toEqual({ text: "Enna venum sollunga", lang: "ta-IN" });
  });

  it("asks for and returns speech only for voice messages", async () => {
    const { llm, res } = say("enna panra", ['{"reply":"Summa dhaan."}'], "pwa");
    expect((await res).speech).toBeUndefined();
    expect(llm.calls[0][0].content).not.toContain('"speech"');
  });
});
