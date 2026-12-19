/**
 * Tanglish: Tamil typed in English letters, mixed with English words ("milk um egg um add pannu").
 * Spelling varies a lot from person to person, so these patterns cover common spellings of a few
 * short commands. Everything else in Tanglish goes to the LLM.
 */
import type { PrefilterHit } from "./prefilter";
import { isKnownCategory } from "./tools/expenses";

// Words that show up in Tanglish but hardly ever in English. One is enough to keep a message away from
// the English patterns, which would read "add milk pannu" as an item called "milk pannu".
const MARKER =
  /\b(pann[uai]\w*|vaa?ng[aiu]\w*|kaa?tt?u\w*|soll[ua]\w*|enna|enakk?u|selav\w*|ser(?:u|unga|thu\w*|thidu\w*|kk?anum)|iruk\w*|ven[ua]m|vendaa?m|naa?lai\w*|naa?lann?ik\w*|inn?ai?k\w*|inniki\w*|manikk?u|k?ku|(?:ny|gn|niy)aa?bag\w*|kaa?lai\w*|saa?ya[n]?gaa?l\w*|raa?thiri\w*|ammakk?u|appakk?u|maathu\w*|eppo|evlo|evalavu|illa|mudinj\w*|aachu|aa?gidu\w*|ippo|dhaan|enga|engae|yaaru?|eppadi|epp?di|edhu|edhukk?u|sonn\w*|theriy\w*|engal\w*|sol(?:l?i)?tt?aa?nga|van(?:th|dh)\w*|varum|e(?:l|zh)un(?:th|dh)\w*)\b/i;

/** "milk um", "office la". In English, "um" is also a hesitation and LA a city, so look at the word before. */
export const PARTICLE = /\b(?:um|la)\b/i;
const NOT_BEFORE_PARTICLE = /^(?:buy|get|add|call|make|set|tell|show|remind|like|so|then|maybe|also|just|about|near|around|visit|la|um)$/i;

function hasParticle(text: string): boolean {
  const after = (re: RegExp) => [...text.matchAll(re)].filter(([, w]) => !NOT_BEFORE_PARTICLE.test(w) && !ENGLISH_WORD.test(w)).length;
  if (after(/\b([A-Za-z0-9]+)\s+la\b/g) > 0) return true; // only a small "la": LA is the city
  const ums = after(/\b([a-z0-9]+)\s+um\b(?!\s*,)/gi);
  return ums > 1 || (ums === 1 && !ENGLISH.test(text));
}

export function isTanglish(text: string): boolean {
  return !/[\u0B80-\u0BFF]/.test(text) && (MARKER.test(text) || hasParticle(text) || /^(?:thanks?|thank you|ok(?:ay)?|seri|super|good (?:morning|night)|bye|hi|hello)\s+(?:da|di|pa|ma|nga)[.!?\s]*$/i.test(text));
}

// Small English words that Tanglish leaves out or replaces with endings (-ku, -la, -um).
const ENGLISH =
  /\b(the|my|me|i|i'm|you|your|it|its|is|are|was|were|am i|do|does|did|have|has|what|what's|when|where|who|how|why|which|to|of|for|from|with|and|on|in|at|an?|this|that|these|those|please|thanks?|hello|hi|hey|good|instead|every|should|can|could|will|need|want)\b/i;

const ENGLISH_WORD = new RegExp(`^${ENGLISH.source}$`, "i");

const FRIENDLY_END = /\s(?:da|daa|di|pa|paa|ma|maa|nga)[.!?\s]*$/i;

/** Clearly English. False for Tanglish, and for messages too short to tell, like "pm" or "milk". */
export function isEnglish(text: string): boolean {
  // "thanks da", "good night pa": the friendly ending makes it Tanglish.
  return !/[\u0B80-\u0BFF]/.test(text) && !isTanglish(text) && !FRIENDLY_END.test(text) && ENGLISH.test(text);
}

const LIST = "(grocery|groceries|maligai|shopping|chores?|vee?ttu\\s*velai|vee?tu\\s*velai|list)(?:\\s*list)?";
const PANNU = "pann(?:u|unga|idu|idunga|iru|irunga|udu)";
const ADD = `(?:add\\s+${PANNU}|seru|serunga|serthudu|serthidu|serthuko|serthukonga|serthu\\s*vidu(?:nga)?)`;
const AMOUNT = "(\\d{1,7}(?:\\.\\d{1,2})?)";
const CUR = "(?:₹|rs\\.?|rupees?|roo?baa?i?|roova|ruba(?:i|a)?)";
const SPENT = "(?:selavu|selav(?:u\\s*)?aa?chu|(?:selavu|spen[td])\\s+(?:pann(?:en|iten|itten)|aa?chu|aagiduchu))";

const ADD_AFTER = new RegExp(`^(.+?)\\s+(?:${LIST}\\s*(?:la|k?ku)\\s+)?${ADD}[.!]?$`, "i");
const ADD_LIST_FIRST = new RegExp(`^${LIST}\\s*(?:la|k?ku)\\s+(.+?)\\s+${ADD}[.!]?$`, "i");
const ADD_SPLIT = new RegExp(`^add\\s+(.+?)\\s+${PANNU}[.!]?$`, "i"); // "add milk pannu"
const SHOW = new RegExp(`^${LIST}\\s*(?:la\\s+)?(?:kaa?tt?u(?:nga)?|soll(?:u|unga)|show\\s+${PANNU}|enna(?:\\s+iruk\\w*)?)\\s*[.?]?$`, "i");
const TICK = /^(.+?)\s+vaa?ng(?:iten|itten|iyaa?chu|iaa?chu|inen|itom|ittom)[.!]?$/i;
const SPENT_ON = new RegExp(`^([a-z][a-z ]{0,30}?)(?:\\s+k?ku)?\\s+${CUR}?\\s*${AMOUNT}\\s*${CUR}?\\s+${SPENT}[.!]?$`, "i");
const SPENT_FIRST = new RegExp(`^${CUR}?\\s*${AMOUNT}\\s*${CUR}?\\s+([a-z][a-z ]{0,30}?)(?:\\s+k?ku)?\\s+${SPENT}[.!]?$`, "i");

const NOT_AN_ITEM = /\b(remind\w*|reminder|alarm|expense|cancel|delete|rupees?|rs)\b|₹|\?/i;
// "amma, adha add pannu": people, pointing words and times are not items.
const NOT_IN_ITEM =
  /\b(amma|appa|please|konjam|innum|oru|inga|anga|antha|andha|indha|intha|a(?:dh|th)a|i(?:dh|th)a|adhu|athu|idhu|ithu|it|this|that|also|ellaa?m|today|tomorrow)\b/i;

function listFrom(word: string | undefined): string {
  return word && /chore|velai/i.test(word) ? "chores" : "groceries";
}

function items(text: string): string[] | null {
  // "milk um egg um": a separate "um" means "and".
  const parts = text
    .split(/\s*(?:,|&|\+|\band\b)\s*|\s+um(?:\s+|$)/i)
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0 || parts.length > 10) return null;
  for (const p of parts) {
    if (p.length > 40 || p.split(/\s+/).length > 3 || !/[a-z]/i.test(p)) return null;
    if (MARKER.test(p) || PARTICLE.test(p) || NOT_IN_ITEM.test(p)) return null;
    if (/um$/i.test(p)) return null; // "paalum" may be paal + um: let the LLM decide
  }
  return parts;
}

/** Only categories we can file under a fixed English name; also undoes a joined "ku" ("petrolku"). */
function category(word: string): string | null {
  const w = word.trim().toLowerCase();
  return [w, w.replace(/k?ku$/, "")].find(isKnownCategory) ?? null;
}

export function tanglishPrefilter(m: string): PrefilterHit | null {
  let r = SPENT_ON.exec(m);
  let spent = r && { amount: r[2], on: r[1] };
  if (!spent && (r = SPENT_FIRST.exec(m))) spent = { amount: r[1], on: r[2] };
  if (spent) {
    const c = category(spent.on);
    return c ? { tool: "add_expense", args: { amount_rupees: Number(spent.amount), category: c } } : null;
  }

  r = SHOW.exec(m);
  if (r) return { tool: "show_list", args: { list: listFrom(r[1]) } };

  if (NOT_AN_ITEM.test(m)) return null;

  let tool: "add_item" | "tick_item" = "add_item";
  let text: string | undefined;
  let list: string | undefined;
  if ((r = ADD_LIST_FIRST.exec(m))) [, list, text] = r;
  else if ((r = ADD_AFTER.exec(m))) [, text, list] = r;
  else if ((r = ADD_SPLIT.exec(m))) text = r[1];
  else if ((r = TICK.exec(m))) {
    tool = "tick_item";
    text = r[1];
  }
  const found = text ? items(text) : null;
  return found ? { tool, args: { list: listFrom(list), items: found } } : null;
}
