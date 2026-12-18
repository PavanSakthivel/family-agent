import { istDay, istMonthRange, istToUnix } from "../../util/time";
import { type Tool, fail, str } from "./types";

/** True when this word has a fixed English category (used by the prefilter for Tamil and Tanglish words). */
export const isKnownCategory = (word: string): boolean => {
  const w = word.toLowerCase();
  return Object.hasOwn(CATEGORY_ALIASES, w) || Object.values(CATEGORY_ALIASES).includes(w);
};

/** Tamil and common words to one English category, so monthly totals group together. */
const CATEGORY_ALIASES: Record<string, string> = {
  vegetable: "vegetables",
  veggies: "vegetables",
  காய்கறி: "vegetables",
  காய்கறிகள்: "vegetables",
  மளிகை: "groceries",
  grocery: "groceries",
  பால்: "milk",
  பெட்ரோல்: "petrol",
  fuel: "petrol",
  மருந்து: "medicine",
  medicines: "medicine",
  கரண்ட்: "electricity",
  மின்சாரம்: "electricity",
  "eb bill": "electricity",
  eb: "electricity",
  பழம்: "fruits",
  பழங்கள்: "fruits",
  fruit: "fruits",
  வாடகை: "rent",
  சாப்பாடு: "food",
  உணவு: "food",
  ஆட்டோ: "transport",
  auto: "transport",
  bus: "transport",
  // Tanglish
  kaikari: "vegetables",
  kaaikari: "vegetables",
  kaigari: "vegetables",
  kaikarigal: "vegetables",
  maligai: "groceries",
  paal: "milk",
  marundhu: "medicine",
  marunthu: "medicine",
  current: "electricity",
  "current bill": "electricity",
  pazham: "fruits",
  palam: "fruits",
  vaadagai: "rent",
  vadagai: "rent",
  saapadu: "food",
  sapadu: "food",
  saappadu: "food",
};

export function normalizeCategory(v: unknown): string | null {
  const s = str(v, 40)?.toLowerCase();
  if (!s) return null;
  return CATEGORY_ALIASES[s] ?? s;
}

const rupees = (paise: number) => Math.round(paise) / 100;

export const addExpense: Tool = {
  name: "add_expense",
  kind: "write",
  doc: 'add_expense {"amount_rupees": 450, "category": short lowercase English word, "note"?: text, "date_ist"?: "YYYY-MM-DD" (default today)}',
  async run(args, ctx) {
    const amount = typeof args.amount_rupees === "string" ? Number(args.amount_rupees) : args.amount_rupees;
    if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
      return fail("amount_rupees must be a positive number");
    }
    const paise = Math.round(amount * 100);
    if (paise < 1) return fail("amount_rupees is too small");
    const category = normalizeCategory(args.category);
    if (!category) return fail("category is required");
    const note = str(args.note);
    let spentAt = ctx.now;
    if (args.date_ist !== undefined && args.date_ist !== null && typeof args.date_ist !== "string") {
      return fail('date_ist must be "YYYY-MM-DD"');
    }
    const dateIst = str(args.date_ist); // blank means today
    if (dateIst && dateIst !== istDay(ctx.now)) {
      // A past day: store noon IST so the row sits inside that day.
      const t = istToUnix(`${dateIst} 12:00`);
      if (t === null) return fail('date_ist must be "YYYY-MM-DD"');
      if (t > ctx.now) return fail("date_ist cannot be in the future");
      spentAt = t;
    }
    const row = await ctx.db
      .prepare(
        "INSERT INTO expenses (user_id, amount_paise, category, note, spent_at) VALUES (?1, ?2, ?3, ?4, ?5) RETURNING id",
      )
      .bind(ctx.user.id, paise, category, note, spentAt)
      .first<{ id: number }>();
    return { ok: true, id: row!.id, amount_rupees: rupees(paise), category, date_ist: istDay(spentAt) };
  },
};

export const expenseSummary: Tool = {
  name: "expense_summary",
  kind: "read",
  doc: 'expense_summary {"month"?: "YYYY-MM" (default this month), "who"?: "family" (default) | "me"}',
  async run(args, ctx) {
    const month = str(args.month) ?? istDay(ctx.now).slice(0, 7);
    const range = istMonthRange(month);
    if (!range) return fail('month must be "YYYY-MM"');
    const who = args.who === undefined || args.who === null ? "family" : str(args.who)?.toLowerCase();
    if (who !== "me" && who !== "family") return fail('who must be "me" or "family"; totals for one other person are not available');
    const mine = who === "me";
    const rows = await ctx.db
      .prepare(
        `SELECT category, SUM(amount_paise) AS paise, COUNT(*) AS n FROM expenses
         WHERE spent_at >= ?1 AND spent_at < ?2 ${mine ? "AND user_id = ?3" : ""}
         GROUP BY category ORDER BY paise DESC`,
      )
      .bind(...(mine ? [range[0], range[1], ctx.user.id] : range))
      .all<{ category: string; paise: number; n: number }>();
    const total = rows.results.reduce((s, r) => s + r.paise, 0);
    return {
      ok: true,
      month,
      who,
      total_rupees: rupees(total),
      by_category: rows.results.map((r) => ({ category: r.category, rupees: rupees(r.paise), entries: r.n })),
    };
  },
};
