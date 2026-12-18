import { isTanglish, PARTICLE, tanglishPrefilter } from "./tanglish";
import { isKnownCategory } from "./tools/expenses";

/**
 * Regex fast paths for the most common short commands, in English and Tamil (Tanglish is in tanglish.ts).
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

/**
 * Strips the Tamil "-um" (and) ending: பாலும் -> பால், முட்டையும் -> முட்டை, பருப்பும் -> பருப்பு.
 * Words without it come back unchanged. Returns null when the spelling could go two ways
 * (கேரட்டும் is கேரட், but தட்டும் is தட்டு), so the LLM decides.
 */
export function stripUm(word: string): string | null {
  if (!word.endsWith("ும்")) return word;
  const stem = word.slice(0, -"ும்".length); // ends in a bare consonant
  const last = stem.slice(-1);
  const before = stem.slice(0, -1);
  if (last === "ய") {
    if (before.endsWith("ா")) return before + "ய்"; // மிளகாயும் -> மிளகாய்
    return /[ிீை்]$/.test(before) ? before : null; // அரிசியும் -> அரிசி, நெய்யும் -> நெய்
  }
  if (before.endsWith("்")) {
    // A Tamil word can't end in two consonants, so the "u" was part of the word: உப்பும் -> உப்பு.
    return /(ப்ப|ண்ட|ந்த|ங்க|ம்ப|ஞ்ச|ற்ற)$/.test(stem) ? stem + "ு" : null;
  }
  if (last === "க" || last === "ற") return stem + "ு"; // மிளகும் -> மிளகு
  return /[லளரழனணம]/.test(last) ? stem + "்" : null;
}

/** "milk, eggs and bread" -> ["milk", "eggs", "bread"]. Null if it doesn't look like a short item list. */
export function splitItems(text: string): string[] | null {
  let t = text.trim().replace(/[.!]+$/, "");
  let parts: (string | null)[];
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
  if (parts.includes(null)) return null;
  const items = parts.filter((p): p is string => !!p);
  if (items.length === 0 || items.length > 10) return null;
  if (items.some((p) => p.length > 40 || p.split(/\s+/).length > 4)) return null;
  return items;
}

/**
 * A Tamil category must be one we can file under an English name, or the LLM picks it.
 * Undoes the joining "u" too: பாலுக்கு arrives as பாலு, which is பால்.
 */
function tamilCategory(word: string): string | null {
  if (!isTamil(word)) return word;
  return [word, word.replace(/ு$/, "்")].find(isKnownCategory) ?? null;
}

const AMOUNT = "(\\d{1,7}(?:\\.\\d{1,2})?)";
const CURRENCY = "(?:₹|rs\\.?|inr|rupees?|ரூ\\.?|ரூபாய்)";

// Built once, not per request: the free plan allows 10 ms of CPU.
const EN_SPENT = new RegExp(`^(?:i\\s+)?spent\\s+${CURRENCY}?\\s*${AMOUNT}\\s*${CURRENCY}?\\s+(?:on|for)\\s+([a-z][a-z ]{0,30}?)[.!]?$`, "i");
const TA_SPENT = new RegExp(
  `^(\\S+?)(?:க்கு)?\\s*${CURRENCY}?\\s*${AMOUNT}\\s*${CURRENCY}?\\s*(?:செலவு|செலவாச்சு|செலவானது|செலவழித்தேன்|செலவு பண்ணேன்|செலவு செய்தேன்)[.!]?$`,
  "i",
);
const EN_SHOW = new RegExp(`^(?:show|list|view|see|what'?s on|what is on)\\s+(?:me\\s+)?(?:the\\s+|my\\s+|our\\s+)?${EN_LIST}(?:\\s+list)?\\s*\\??$`, "i");
const TA_SHOW = new RegExp(`^${TA_LIST}\\s*(?:லிஸ்ட்|பட்டியல்)\\S*\\s*(?:காட்டு|காட்டவும்|சொல்லு|சொல்|என்ன|பார்)?\\s*\\??$`);
const EN_ADD = new RegExp(`^(?:please\\s+)?add\\s+(.+?)(?:\\s+(?:to|in|on)\\s+(?:the\\s+|my\\s+|our\\s+)?${EN_LIST}(?:\\s+list)?)?[.!]?$`, "i");
const TA_ADD = new RegExp(
  `^(.+?)\\s*(?:${TA_LIST}\\s*(?:லிஸ்ட்|பட்டியல்)\\S*\\s*)?(?:சேர்|சேர்க்கவும்|சேர்த்து\\s*விடு|சேர்த்துவிடு|சேர்த்திடு|ஆட்\\s*பண்ணு|add\\s*பண்ணு)[.!]?$`,
  "i",
);
// Group 1 is the items, group 2 the list.
const EN_TICK = new RegExp(`^(?:tick(?:\\s+off)?|cross\\s+off|bought|got)\\s+(.+?)(?:\\s+(?:from|on)\\s+(?:the\\s+)?${EN_LIST}(?:\\s+list)?)?[.!]?$`, "i");

export function prefilter(message: string): PrefilterHit | null {
  const m = message.trim().replace(/\s+/g, " ");
  if (m.length > 200) return null;
  if (isTanglish(m)) return tanglishPrefilter(m);
  if (PARTICLE.test(m)) return null; // "add milk um bread to my list": let the LLM decide
  let r: RegExpExecArray | null;

  // ---- expenses: "spent 450 on vegetables", "காய்கறிக்கு 450 ரூபாய் செலவு"
  r = EN_SPENT.exec(m);
  if (r && r[2].trim().split(/\s+/).length <= 2) {
    return { tool: "add_expense", args: { amount_rupees: Number(r[1]), category: r[2].trim() } };
  }
  r = TA_SPENT.exec(m);
  if (r) {
    const category = tamilCategory(r[1]);
    return category ? { tool: "add_expense", args: { amount_rupees: Number(r[2]), category } } : null;
  }

  // ---- show a list: "show groceries", "what's on the grocery list", "மளிகை லிஸ்ட் காட்டு"
  r = EN_SHOW.exec(m);
  if (r) return { tool: "show_list", args: { list: listFrom(r[1]) } };
  r = TA_SHOW.exec(m);
  if (r) return { tool: "show_list", args: { list: listFrom(r[1]) } };

  if (NOT_A_LIST.test(m)) return null;

  // ---- add: "add milk and eggs", "add rice to groceries", "பால் மற்றும் முட்டை சேர்"
  r = EN_ADD.exec(m);
  if (r) {
    const items = splitItems(r[1]);
    if (items) return { tool: "add_item", args: { list: listFrom(r[2]), items } };
    return null;
  }
  r = TA_ADD.exec(m);
  if (r) {
    const items = splitItems(r[1]);
    if (items) return { tool: "add_item", args: { list: listFrom(r[2]), items } };
    return null;
  }

  // ---- tick: "tick milk", "bought milk and eggs", "பால் வாங்கியாச்சு"
  r = EN_TICK.exec(m);
  if (r) {
    if (/^got\b/i.test(m) && !r[2]) return null; // "got home", "got it"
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
