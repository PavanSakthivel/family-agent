import { beforeEach, describe, expect, it } from "vitest";
import type { User } from "../src/auth";
import { replyLanguage, runAgent } from "../src/agent/agent";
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
    expect((await chat("milk um egg um add pannu")).reply).toBe("Groceries list la add panniten: milk, egg.");
    expect((await chat("kaikari ku 450 selavu")).reply).toBe("₹450 selavu note panniten (vegetables).");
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
