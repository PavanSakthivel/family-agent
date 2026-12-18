import { describe, expect, it } from "vitest";
import { prefilter, splitItems, stripUm } from "../src/agent/prefilter";

describe("prefilter: English", () => {
  it.each([
    ["add milk and eggs", { tool: "add_item", args: { list: "groceries", items: ["milk", "eggs"] } }],
    ["Add rice, dal & oil to groceries", { tool: "add_item", args: { list: "groceries", items: ["rice", "dal", "oil"] } }],
    ["add sweep the terrace to chores", { tool: "add_item", args: { list: "chores", items: ["sweep the terrace"] } }],
    ["show groceries", { tool: "show_list", args: { list: "groceries" } }],
    ["what's on the grocery list?", { tool: "show_list", args: { list: "groceries" } }],
    ["tick milk", { tool: "tick_item", args: { list: "groceries", items: ["milk"] } }],
    ["bought milk and eggs", { tool: "tick_item", args: { list: "groceries", items: ["milk", "eggs"] } }],
    ["got milk from the grocery list", { tool: "tick_item", args: { list: "groceries", items: ["milk"] } }],
    ["spent 450 on vegetables", { tool: "add_expense", args: { amount_rupees: 450, category: "vegetables" } }],
    ["I spent Rs 1200.50 for petrol", { tool: "add_expense", args: { amount_rupees: 1200.5, category: "petrol" } }],
  ])("%s", (msg, want) => {
    expect(prefilter(msg)).toEqual(want);
  });

  it.each([
    "remind me to call the plumber tomorrow 10am",
    "add a reminder for amma's medicine at 9",
    "add 500 rupees to expenses",
    "add milk?",
    "spent 450 on vegetables at the market near our house",
    "what should I cook today",
    "got it",
    "got home",
    "got fever",
    "got stuck in traffic",
    "add the thing my wife mentioned yesterday about the school trip forms",
  ])("leaves %s to the LLM", (msg) => {
    expect(prefilter(msg)).toBeNull();
  });
});

describe("prefilter: Tamil", () => {
  it.each([
    ["பால் மற்றும் முட்டை சேர்", { tool: "add_item", args: { list: "groceries", items: ["பால்", "முட்டை"] } }],
    ["பாலும் முட்டையும் சேர்", { tool: "add_item", args: { list: "groceries", items: ["பால்", "முட்டை"] } }],
    ["அரிசி, பருப்பு மளிகை லிஸ்ட்ல சேர்", { tool: "add_item", args: { list: "groceries", items: ["அரிசி", "பருப்பு"] } }],
    ["பருப்பும் உப்பும் சேர்", { tool: "add_item", args: { list: "groceries", items: ["பருப்பு", "உப்பு"] } }],
    ["பாலுக்கு 60 ரூபாய் செலவு", { tool: "add_expense", args: { amount_rupees: 60, category: "பால்" } }],
    ["மளிகை லிஸ்ட் காட்டு", { tool: "show_list", args: { list: "groceries" } }],
    ["பால் வாங்கியாச்சு", { tool: "tick_item", args: { list: "groceries", items: ["பால்"] } }],
    ["காய்கறிக்கு 450 ரூபாய் செலவு", { tool: "add_expense", args: { amount_rupees: 450, category: "காய்கறி" } }],
    ["பெட்ரோல் ₹500 செலவு", { tool: "add_expense", args: { amount_rupees: 500, category: "பெட்ரோல்" } }],
  ])("%s", (msg, want) => {
    expect(prefilter(msg)).toEqual(want);
  });

  it.each(["நாளை காலை 10 மணிக்கு பிளம்பரை அழைக்க நினைவூட்டு", "இன்று என்ன சமைக்கலாம்?", "கேரட்டும் பாலும் சேர்", "மிளகு 50 ரூபாய் செலவு"])("leaves %s to the LLM", (msg) => {
    expect(prefilter(msg)).toBeNull();
  });
});

describe("splitItems", () => {
  it("rejects long or rambling item lists", () => {
    expect(splitItems("a, b, c, d, e, f, g, h, i, j, k")).toBeNull();
    expect(splitItems("the big blue box from the top shelf")).toBeNull();
  });
});

describe("stripUm", () => {
  it.each([
    ["பாலும்", "பால்"],
    ["தயிரும்", "தயிர்"],
    ["பழமும்", "பழம்"],
    ["முட்டையும்", "முட்டை"],
    ["அரிசியும்", "அரிசி"],
    ["நெய்யும்", "நெய்"],
    ["மிளகாயும்", "மிளகாய்"],
    ["பருப்பும்", "பருப்பு"],
    ["உப்பும்", "உப்பு"],
    ["பூண்டும்", "பூண்டு"],
    ["மிளகும்", "மிளகு"],
    ["வெங்காயம்", "வெங்காயம்"],
  ])("%s -> %s", (word, want) => {
    expect(stripUm(word)).toBe(want);
  });

  it("gives up when the spelling is ambiguous", () => {
    expect(stripUm("கேரட்டும்")).toBeNull();
    expect(stripUm("மாவும்")).toBeNull();
  });
});
