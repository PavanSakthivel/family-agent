import { formatIst, istToUnix } from "../util/time";
import type { ToolResult } from "./tools";

export type Lang = "en" | "ta" | "tanglish";

const LIST_TA: Record<string, string> = { groceries: "மளிகை லிஸ்ட்", chores: "வீட்டு வேலை லிஸ்ட்" };

function when(dueIst: unknown): string {
  const t = istToUnix(String(dueIst));
  return t === null ? String(dueIst) : formatIst(t);
}

const title = (s: string) => s[0].toUpperCase() + s.slice(1);
const join = (xs: unknown[]) => xs.map(String).join(", ");

/**
 * A plain confirmation of one tool result, with no LLM. Used by the prefilter, and
 * as the reply when the LLM fails after a tool already ran, so a save is never silent.
 */
export function confirm(tool: string, r: ToolResult, lang: Lang): string {
  const say = (en: string, ta: string, tanglish: string) => (lang === "ta" ? ta : lang === "tanglish" ? tanglish : en);
  if (!r.ok) return say(`I couldn't do that: ${r.error}`, `செய்ய முடியவில்லை: ${r.error}`, `Panna mudiyala: ${r.error}`);
  const x = r as Record<string, any>;
  switch (tool) {
    case "add_reminder": {
      const me = say("you", "உங்களுக்கு", "ungaluku");
      const who = join((x.saved as { for: string }[]).map((s) => (s.for === "me" ? me : s.for)));
      const what = `${x.text}, ${when(x.due_ist)}.`;
      return say(`Reminder set for ${who}: ${what}`, `நினைவூட்டல் வைத்தேன் (${who}): ${what}`, `Reminder vechiten (${who}): ${what}`);
    }
    case "update_reminder": {
      const what = `${x.text}, ${when(x.due_ist)}.`;
      return say(`Updated: ${what}`, `மாற்றினேன்: ${what}`, `Maathiten: ${what}`);
    }
    case "cancel_reminder":
      return say(`Cancelled: ${x.text}.`, `ரத்து செய்தேன்: ${x.text}.`, `Cancel panniten: ${x.text}.`);
    case "list_reminders": {
      const rs = x.reminders as { text: string; due_ist: string; for: string }[];
      if (rs.length === 0) return say("No reminders coming up.", "நினைவூட்டல்கள் எதுவும் இல்லை.", "Ungaluku ippo reminder edhuvum illa.");
      return rs.map((m) => `• ${m.text}, ${when(m.due_ist)} ${say(`(for ${m.for})`, `(${m.for})`, `(${m.for})`)}`).join("\n");
    }
    case "add_item": {
      const parts: string[] = [];
      const added = join(x.added);
      const already = join(x.already_on_list);
      if (added) parts.push(say(`Added to ${x.list}: ${added}.`, `${LIST_TA[x.list]}-ல் சேர்த்தேன்: ${added}.`, `${title(x.list)} list la add panniten: ${added}.`));
      if (already) parts.push(say(`Already on the list: ${already}.`, `ஏற்கனவே இருக்கிறது: ${already}.`, `Already list la iruku: ${already}.`));
      return parts.join(" ");
    }
    case "tick_item": {
      const parts: string[] = [];
      const ticked = join(x.ticked);
      const missing = join(x.not_found);
      if (ticked) parts.push(say(`Ticked off: ${ticked}.`, `முடிந்தது: ${ticked}.`, `Tick panniten: ${ticked}.`));
      if (missing) parts.push(say(`Not on the ${x.list} list: ${missing}.`, `லிஸ்ட்டில் இல்லை: ${missing}.`, `${title(x.list)} list la illa: ${missing}.`));
      for (const a of x.ambiguous as { item: string; matches: string[] }[]) {
        const m = join(a.matches);
        parts.push(say(`Which "${a.item}"? ${m}`, `"${a.item}" எது? ${m}`, `Endha "${a.item}"? ${m}`));
      }
      return parts.join(" ");
    }
    case "show_list": {
      if (x.items.length === 0) {
        return say(`The ${x.list} list is empty.`, `${LIST_TA[x.list]} காலியாக உள்ளது.`, `${title(x.list)} list la edhuvum illa.`);
      }
      const head = say(title(x.list), LIST_TA[x.list], `${title(x.list)} list`);
      return `${head}:\n${(x.items as string[]).map((i) => `• ${i}`).join("\n")}`;
    }
    case "add_expense":
      return say(
        `Logged ₹${x.amount_rupees} for ${x.category}.`,
        `₹${x.amount_rupees} செலவு பதிவு செய்தேன் (${x.category}).`,
        `₹${x.amount_rupees} selavu note panniten (${x.category}).`,
      );
    case "expense_summary": {
      const lines = (x.by_category as { category: string; rupees: number }[]).map((c) => `• ${c.category}: ₹${c.rupees}`);
      const total = `₹${x.total_rupees}`;
      return [say(`Spent in ${x.month}: ${total}`, `${x.month} மொத்த செலவு: ${total}`, `${x.month} motha selavu: ${total}`), ...lines].join("\n");
    }
    default:
      return say("Done.", "முடிந்தது.", "Mudinjiduchu.");
  }
}
