import { notesQuery, rankNotes, type Note } from "../notes";
import { istDay } from "../../util/time";
import { type Tool, type ToolContext, fail, int, str } from "./types";

const MAX_TEXT = 300;
const MAX_FOUND = 40;

const BILL =
  /\b(?:eb|tneb|tangedco|electric\w*|current bill|gas|indane|water|consumer|policy|lic|insurance|fastag|phone|mobile)\b|மின்|கேஸ்|போன்/i;
const BANK = /\b(?:cards?|debit|credit|bank\w*|upi|aadh?aa?r|adh?aa?r)\b|ஆதார்|கார்டு|வங்கி|பேங்க்/i;

/**
 * Bank secrets don't belong here: every fact is sent to the LLM providers, and anyone with the phone can ask for it.
 * Catches card-like numbers, OTPs, CVVs, and bank or card PINs and passwords. Wifi passwords are fine.
 */
export function isBankSecret(text: string): boolean {
  // 12 to 19 digits look like a card or Aadhaar number, unless it is a phone number (+91 ...) or the text says it is a bill's.
  const bill = BILL.test(text) && !BANK.test(text);
  for (const [n] of text.matchAll(/\+?\d(?:[ -]?\d){11,18}/g)) {
    const phone = n.startsWith("+") && n.replace(/\D/g, "").length <= 13;
    if (!phone && !bill) return true;
  }
  if (/\b(?:otp|cvv)\b/i.test(text)) return true;
  return (
    /\b(?:atm|bank\w*|card|debit|credit|upi|gpay|phonepe|paytm|net ?banking)\b/i.test(text) &&
    /\b(?:m?pin|password|passcode)\b/i.test(text)
  );
}

/**
 * A note this person may change or delete: their own, or any shared one. Shared facts belong to the whole
 * family on purpose, so whoever notices the wifi password changed can correct it.
 */
async function editable(ctx: ToolContext, by: { id: number } | { text: string }): Promise<Pick<Note, "id" | "text" | "shared"> | null> {
  return ctx.db
    .prepare(
      `SELECT id, text, shared FROM notes
       WHERE (user_id = ?1 OR shared = 1) AND ${"id" in by ? "id = ?2" : "lower(text) = lower(?2)"}
       ORDER BY updated_at DESC, id DESC LIMIT 1`,
    )
    .bind(ctx.user.id, "id" in by ? by.id : by.text)
    .first();
}

export const remember: Tool = {
  name: "remember",
  kind: "write",
  doc: 'remember {"text": the fact, "shared"?: true only if they want the family to know it too, "replaces"?: note id when an earlier fact changed}',
  async run(args, ctx) {
    const text = str(args.text, MAX_TEXT);
    if (!text) return fail("text is required");
    if (isBankSecret(text)) {
      return fail("bank PINs, passwords, OTPs, and card or Aadhaar numbers are never saved, to keep them safe. Say so kindly.");
    }
    const shared = args.shared === true || args.shared === "true";
    let old: Awaited<ReturnType<typeof editable>>;
    if (args.replaces === undefined || args.replaces === null) old = await editable(ctx, { text });
    else {
      const id = int(args.replaces);
      if (id === null) return fail("replaces must be a note id");
      old = await editable(ctx, { id });
      if (!old) return fail(`there is no note ${id}; leave "replaces" out to save a new one`);
    }
    if (old) {
      // A changed fact keeps who can see it, unless they now ask to share it. It never becomes private by accident.
      await ctx.db
        .prepare("UPDATE notes SET text = ?1, shared = MAX(shared, ?2), updated_at = ?3 WHERE id = ?4")
        .bind(text, shared ? 1 : 0, ctx.now, old.id)
        .run();
      return { ok: true, id: old.id, text, shared: shared || old.shared === 1, ...(old.text !== text ? { before: old.text } : {}) };
    }
    const row = await ctx.db
      .prepare("INSERT INTO notes (user_id, text, shared, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?4) RETURNING id")
      .bind(ctx.user.id, text, shared ? 1 : 0, ctx.now)
      .first<{ id: number }>();
    return { ok: true, id: row!.id, text, shared };
  },
};

export const recall: Tool = {
  name: "recall",
  kind: "read",
  doc: 'recall {"query": what to look for} (facts saved earlier)',
  async run(args, ctx) {
    const all = (await notesQuery(ctx.db, ctx.user.id).all<Note>()).results;
    const found = rankNotes(all, `${str(args.query) ?? ""} ${ctx.message ?? ""}`).slice(0, MAX_FOUND);
    return {
      ok: true,
      facts: found.map(({ note: n }) => ({
        id: n.id,
        text: n.text,
        since: istDay(n.updated_at),
        from: n.user_id === ctx.user.id ? "me" : n.by_name,
        shared: n.shared === 1,
      })),
      ...(all.length > found.length ? { not_shown: all.length - found.length } : {}),
    };
  },
};

export const forget: Tool = {
  name: "forget",
  kind: "write",
  doc: 'forget {"id": note id}',
  async run(args, ctx) {
    const id = int(args.id);
    if (id === null) return fail("id must be a note id; use recall to find it");
    const note = await editable(ctx, { id });
    if (!note) return fail(`there is no note ${id}; use recall to find it`);
    await ctx.db.prepare("DELETE FROM notes WHERE id = ?1").bind(id).run();
    return { ok: true, text: note.text };
  },
};
