/**
 * Regex fast paths for the most common short commands, in English and Tamil.
 * A hit runs one tool with no LLM call, which saves the free daily quota.
 * Anything unusual returns null and goes to the LLM, so these stay strict.
 */

export interface PrefilterHit {
  tool: "add_item" | "tick_item" | "show_list" | "add_expense";
  args: Record<string, unknown>;
}

const TAMIL = /[஀-௿]/;

export function isTamil(text: string): boolean {
  return TAMIL.test(text);
}

// Words that mean the message is about something else (a reminder, money, a question).
const NOT_A_LIST =
  /\b(remind|reminder|alarm|expense|spent|spend|cancel|delete|rupees?|rs)\b|₹|நினைவு|ஞாபக|செலவு|ரூபாய்|\?/i;

const EN_LIST = "(grocery|groceries|shopping|chores?)";
const TA_LIST = "(மளிகை|வீட்டு\\s*வேலை|வேலை)";

function listFrom(word: string | undefined): string {
  if (!word) return "groceries";
  return /chore|வேலை/i.test(word) ? "chores" : "groceries";
}

/** Strips the Tamil "-um" (and) ending: பாலும் -> பால், முட்டையும் -> முட்டை. */
function stripUm(word: string): string {
  if (word.endsWith("யும்")) return word.slice(0, -"யும்".length);
  if (word.endsWith("ும்")) return word.slice(0, -"ும்".length) + "்";
  return word;
}

/** "milk, eggs and bread" -> ["milk", "eggs", "bread"]. Null if it doesn't look like a short item list. */
export function splitItems(text: string): string[] | null {
  let t = text.trim().replace(/[.!]+$/, "");
  let parts: string[];
  const words = t.split(/\s+/);
  if (isTamil(t) && words.length > 1 && words.every((w) => /ும்$/.test(w))) {
    parts = words.map(stripUm);
  } else {
    t = t.replace(/^(some|a|an|the)\s+/i, "");
    parts = t
      .split(/\s*(?:,|&|\+|\band\b|மற்றும்)\s*/i)
      .map((p) => p.trim().replace(/^(some|a|an|the)\s+/i, ""))
      .map((p) => (isTamil(p) && p.split(/\s+/).length === 1 ? stripUm(p) : p));
  }
  parts = parts.filter(Boolean);
  if (parts.length === 0 || parts.length > 10) return null;
  if (parts.some((p) => p.length > 40 || p.split(/\s+/).length > 4)) return null;
  return parts;
}

const AMOUNT = "(\\d{1,7}(?:\\.\\d{1,2})?)";
const CURRENCY = "(?:₹|rs\\.?|inr|rupees?|ரூ\\.?|ரூபாய்)";

export function prefilter(message: string): PrefilterHit | null {
  const m = message.trim().replace(/\s+/g, " ");
  if (m.length > 200) return null;
  let r: RegExpExecArray | null;

  // ---- expenses: "spent 450 on vegetables", "காய்கறிக்கு 450 ரூபாய் செலவு"
  r = new RegExp(`^(?:i\\s+)?spent\\s+${CURRENCY}?\\s*${AMOUNT}\\s*${CURRENCY}?\\s+(?:on|for)\\s+([a-z][a-z ]{0,30}?)[.!]?$`, "i").exec(m);
  if (r && r[2].trim().split(/\s+/).length <= 2) {
    return { tool: "add_expense", args: { amount_rupees: Number(r[1]), category: r[2].trim() } };
  }
  r = new RegExp(
    `^(\\S+?)(?:க்கு|கு)?\\s*${CURRENCY}?\\s*${AMOUNT}\\s*${CURRENCY}?\\s*(?:செலவு|செலவாச்சு|செலவானது|செலவழித்தேன்|செலவு பண்ணேன்|செலவு செய்தேன்)[.!]?$`,
    "i",
  ).exec(m);
  if (r) return { tool: "add_expense", args: { amount_rupees: Number(r[2]), category: r[1] } };

  // ---- show a list: "show groceries", "what's on the grocery list", "மளிகை லிஸ்ட் காட்டு"
  r = new RegExp(`^(?:show|list|view|see|what'?s on|what is on)\\s+(?:me\\s+)?(?:the\\s+|my\\s+|our\\s+)?${EN_LIST}(?:\\s+list)?\\s*\\??$`, "i").exec(m);
  if (r) return { tool: "show_list", args: { list: listFrom(r[1]) } };
  r = new RegExp(`^${TA_LIST}\\s*(?:லிஸ்ட்|பட்டியல்)\\S*\\s*(?:காட்டு|காட்டவும்|சொல்லு|சொல்|என்ன|பார்)?\\s*\\??$`).exec(m);
  if (r) return { tool: "show_list", args: { list: listFrom(r[1]) } };

  if (NOT_A_LIST.test(m)) return null;

  // ---- add: "add milk and eggs", "add rice to groceries", "பால் மற்றும் முட்டை சேர்"
  r = new RegExp(`^(?:please\\s+)?add\\s+(.+?)(?:\\s+(?:to|in|on)\\s+(?:the\\s+|my\\s+|our\\s+)?${EN_LIST}(?:\\s+list)?)?[.!]?$`, "i").exec(m);
  if (r) {
    const items = splitItems(r[1]);
    if (items) return { tool: "add_item", args: { list: listFrom(r[2]), items } };
    return null;
  }
  r = new RegExp(
    `^(.+?)\\s*(?:${TA_LIST}\\s*(?:லிஸ்ட்|பட்டியல்)\\S*\\s*)?(?:சேர்|சேர்க்கவும்|சேர்த்து\\s*விடு|சேர்த்துவிடு|சேர்த்திடு|ஆட்\\s*பண்ணு|add\\s*பண்ணு)[.!]?$`,
    "i",
  ).exec(m);
  if (r) {
    const items = splitItems(r[1]);
    if (items) return { tool: "add_item", args: { list: listFrom(r[2]), items } };
    return null;
  }

  // ---- tick: "tick milk", "bought milk and eggs", "பால் வாங்கியாச்சு"
  r = new RegExp(`^(?:tick(?:\\s+off)?|cross\\s+off|bought|got)\\s+(.+?)(?:\\s+(?:from|on)\\s+(?:the\\s+)?${EN_LIST}(?:\\s+list)?)?[.!]?$`, "i").exec(m);
  if (r) {
    const items = splitItems(r[1]);
    if (items) return { tool: "tick_item", args: { list: listFrom(r[2]), items } };
    return null;
  }
  r = /^(.+?)\s*(?:வாங்கியாச்சு|வாங்கிட்டேன்|வாங்கினேன்|வாங்கிவிட்டேன்)[.!]?$/.exec(m);
  if (r) {
    const items = splitItems(r[1]);
    if (items) return { tool: "tick_item", args: { list: "groceries", items } };
  }
  return null;
}
