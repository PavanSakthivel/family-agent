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
/** "milk, eggs and bread" */
const and = (xs: unknown[]) => join(xs).replace(/, ([^,]*)$/, " and $1");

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
      return say(`Okay, I'll remind ${who}: ${what}`, `சரி, ${who} ஞாபகப்படுத்துறேன்: ${what}`, `Seri, ${who} nyabagam paduthuren: ${what}`);
    }
    case "update_reminder": {
      const what = `${x.text}, ${when(x.due_ist)}.`;
      return say(`Okay, changed it: ${what}`, `சரி, மாத்திட்டேன்: ${what}`, `Seri, maathiten: ${what}`);
    }
    case "cancel_reminder":
      return say(`Okay, cancelled: ${x.text}.`, `சரி, கேன்சல் பண்ணிட்டேன்: ${x.text}.`, `Seri, cancel panniten: ${x.text}.`);
    case "list_reminders": {
      const rs = x.reminders as { text: string; due_ist: string; for: string }[];
      if (rs.length === 0) return say("You have nothing coming up.", "இப்போ ரிமைண்டர் எதுவும் இல்ல.", "Ungaluku ippo reminder edhuvum illa.");
      return rs.map((m) => `• ${m.text}, ${when(m.due_ist)} ${say(`(for ${m.for})`, `(${m.for})`, `(${m.for})`)}`).join("\n");
    }
    case "add_item": {
      const parts: string[] = [];
      const added = join(x.added);
      const already = join(x.already_on_list);
      const chores = x.list === "chores";
      if (added) parts.push(say(`Okay, ${and(x.added)} added to the ${x.list} list.`, `சரி, ${added} ${chores ? "வீட்டு வேலை " : ""}லிஸ்ட்ல போட்டுட்டேன்.`, `Seri, ${added} ${chores ? "chores " : ""}list la potuten.`));
      if (already) parts.push(say(`You already have ${and(x.already_on_list)} on the list.`, `${already} ஏற்கனவே லிஸ்ட்ல இருக்கு.`, `${title(already)} already list la iruku.`));
      return parts.join(" ");
    }
    case "tick_item": {
      const parts: string[] = [];
      const ticked = join(x.ticked);
      const missing = join(x.not_found);
      if (ticked) parts.push(say(`Nice, ${and(x.ticked)} off the list.`, `சூப்பர், ${ticked} லிஸ்ட்ல இருந்து எடுத்துட்டேன்.`, `Super, ${ticked} list la irundhu eduthuten.`));
      if (missing) parts.push(say(`I don't see ${and(x.not_found)} on the ${x.list} list.`, `${missing} லிஸ்ட்ல இல்லையே.`, `${title(missing)} list la illaye.`));
      for (const a of x.ambiguous as { item: string; matches: string[] }[]) {
        const m = join(a.matches);
        parts.push(say(`Which ${a.item}: ${m}?`, `எந்த ${a.item}? ${m}?`, `Endha ${a.item}? ${m}?`));
      }
      return parts.join(" ");
    }
    case "show_list": {
      if (x.items.length === 0) {
        return say(`Nothing on the ${x.list} list right now.`, `${LIST_TA[x.list]}ல இப்போ எதுவும் இல்ல.`, `${title(x.list)} list la ippo edhuvum illa.`);
      }
      const head = x.list === "chores" ? say("Still to do", "இன்னும் பண்ண வேண்டியது", "Innum panna vendiyadhu") : say("Still to buy", "இன்னும் வாங்க வேண்டியது", "Innum vaanga vendiyadhu");
      return `${head}:\n${(x.items as string[]).map((i) => `• ${i}`).join("\n")}`;
    }
    case "add_expense":
      return say(
        `Noted, ₹${x.amount_rupees} for ${x.category}.`,
        `சரி, ₹${x.amount_rupees} செலவு குறிச்சுக்கிட்டேன் (${x.category}).`,
        `Seri, ${x.category} ku ₹${x.amount_rupees} note panniten.`,
      );
    case "expense_summary": {
      const lines = (x.by_category as { category: string; rupees: number }[]).map((c) => `• ${c.category}: ₹${c.rupees}`);
      const total = `₹${x.total_rupees}`;
      return [say(`Spent in ${x.month}: ${total}`, `${x.month} மொத்த செலவு: ${total}`, `${x.month} motha selavu: ${total}`), ...lines].join("\n");
    }
    case "remember":
      if (x.shared) {
        return say("Noted. Anyone at home can ask me for it.", "சரி, குறிச்சுக்கிட்டேன். வீட்ல யார் கேட்டாலும் சொல்றேன்.", "Seri, note panniten. Veetla yaar kettalum solren.");
      }
      return say(`Okay, I'll remember: ${x.text}.`, `சரி, ஞாபகம் வெச்சுக்கிறேன்: ${x.text}.`, `Seri, nyabagam vechukaren: ${x.text}.`);
    case "recall": {
      const facts = x.facts as { text: string }[];
      if (facts.length === 0) return say("You haven't told me that yet.", "அதை இன்னும் நீங்க சொல்லல.", "Adha innum neenga sollala.");
      return facts.slice(0, 10).map((f) => `• ${f.text}`).join("\n");
    }
    case "forget":
      return say(`Okay, forgotten: ${x.text}.`, `சரி, மறந்துட்டேன்: ${x.text}.`, `Seri, marandhuten: ${x.text}.`);
    default:
      return say("Done.", "முடிந்தது.", "Mudinjiduchu.");
  }
}
