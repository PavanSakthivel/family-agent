import { formatIst, istToUnix } from "../util/time";
import type { ToolResult } from "./tools";

export type Lang = "en" | "ta";

const LIST_TA: Record<string, string> = { groceries: "மளிகை லிஸ்ட்", chores: "வீட்டு வேலை லிஸ்ட்" };

function when(dueIst: unknown): string {
  const t = istToUnix(String(dueIst));
  return t === null ? String(dueIst) : formatIst(t);
}

const join = (xs: unknown[]) => xs.map(String).join(", ");

/**
 * A plain confirmation of one tool result, with no LLM. Used by the prefilter, and
 * as the reply when the LLM fails after a tool already ran, so a save is never silent.
 */
export function confirm(tool: string, r: ToolResult, lang: Lang): string {
  const ta = lang === "ta";
  if (!r.ok) return ta ? `செய்ய முடியவில்லை: ${r.error}` : `I couldn't do that: ${r.error}`;
  const x = r as Record<string, any>;
  switch (tool) {
    case "add_reminder": {
      const who = join((x.saved as { for: string }[]).map((s) => (s.for === "me" ? (ta ? "உங்களுக்கு" : "you") : s.for)));
      return ta
        ? `நினைவூட்டல் வைத்தேன் (${who}): ${x.text}, ${when(x.due_ist)}.`
        : `Reminder set for ${who}: ${x.text}, ${when(x.due_ist)}.`;
    }
    case "update_reminder":
      return ta ? `மாற்றினேன்: ${x.text}, ${when(x.due_ist)}.` : `Updated: ${x.text}, ${when(x.due_ist)}.`;
    case "cancel_reminder":
      return ta ? `ரத்து செய்தேன்: ${x.text}.` : `Cancelled: ${x.text}.`;
    case "list_reminders": {
      const rs = x.reminders as { text: string; due_ist: string; for: string }[];
      if (rs.length === 0) return ta ? "நினைவூட்டல்கள் எதுவும் இல்லை." : "No reminders coming up.";
      return rs.map((m) => `• ${m.text}, ${when(m.due_ist)}${ta ? ` (${m.for})` : ` (for ${m.for})`}`).join("\n");
    }
    case "add_item": {
      const parts: string[] = [];
      if (x.added.length) {
        parts.push(ta ? `${LIST_TA[x.list]}-ல் சேர்த்தேன்: ${join(x.added)}.` : `Added to ${x.list}: ${join(x.added)}.`);
      }
      if (x.already_on_list.length) {
        parts.push(ta ? `ஏற்கனவே இருக்கிறது: ${join(x.already_on_list)}.` : `Already on the list: ${join(x.already_on_list)}.`);
      }
      return parts.join(" ");
    }
    case "tick_item": {
      const parts: string[] = [];
      if (x.ticked.length) parts.push(ta ? `முடிந்தது: ${join(x.ticked)}.` : `Ticked off: ${join(x.ticked)}.`);
      if (x.not_found.length) {
        parts.push(ta ? `லிஸ்ட்டில் இல்லை: ${join(x.not_found)}.` : `Not on the ${x.list} list: ${join(x.not_found)}.`);
      }
      for (const a of x.ambiguous as { item: string; matches: string[] }[]) {
        parts.push(ta ? `"${a.item}" எது? ${join(a.matches)}` : `Which "${a.item}"? ${join(a.matches)}`);
      }
      return parts.join(" ");
    }
    case "show_list": {
      if (x.items.length === 0) return ta ? `${LIST_TA[x.list]} காலியாக உள்ளது.` : `The ${x.list} list is empty.`;
      return `${ta ? LIST_TA[x.list] : x.list[0].toUpperCase() + x.list.slice(1)}:\n${(x.items as string[]).map((i) => `• ${i}`).join("\n")}`;
    }
    case "add_expense":
      return ta
        ? `₹${x.amount_rupees} செலவு பதிவு செய்தேன் (${x.category}).`
        : `Logged ₹${x.amount_rupees} for ${x.category}.`;
    case "expense_summary": {
      const lines = (x.by_category as { category: string; rupees: number }[]).map((c) => `• ${c.category}: ₹${c.rupees}`);
      const head = ta ? `${x.month} மொத்த செலவு: ₹${x.total_rupees}` : `Spent in ${x.month}: ₹${x.total_rupees}`;
      return [head, ...lines].join("\n");
    }
    default:
      return ta ? "முடிந்தது." : "Done.";
  }
}
