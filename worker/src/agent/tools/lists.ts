import { type Tool, type ToolContext, fail, str, strList } from "./types";

export const LISTS = ["groceries", "chores"] as const;
export type ListName = (typeof LISTS)[number];

const LIST_ALIASES: Record<string, ListName> = {
  grocery: "groceries",
  groceries: "groceries",
  shopping: "groceries",
  மளிகை: "groceries",
  "மளிகை சாமான்": "groceries",
  சாமான்: "groceries",
  maligai: "groceries",
  "veetu velai": "chores",
  "veettu velai": "chores",
  chore: "chores",
  chores: "chores",
  tasks: "chores",
  todo: "chores",
  வேலை: "chores",
  "வீட்டு வேலை": "chores",
};

/** Maps "grocery", "மளிகை" and the like to a list name. Missing means groceries; unknown means null. */
export function normalizeList(v: unknown): ListName | null {
  const s = str(v, 40)?.toLowerCase();
  if (!s) return "groceries";
  return LIST_ALIASES[s.replace(/\s+(list|லிஸ்ட்|பட்டியல்)$/, "")] ?? null;
}

const sameWord = (a: string, b: string) =>
  a === b || a === `${b}s` || b === `${a}s` || a === `${b}es` || b === `${a}es`;

/** Whole-word match: "dal" is in "toor dal" and "egg" in "eggs", but "apple" is not in "pineapple". */
function containsWords(text: string, wanted: string): boolean {
  const t = text.toLowerCase().split(/\s+/);
  const w = wanted.toLowerCase().split(/\s+/);
  return t.some((_, i) => i + w.length <= t.length && w.every((x, k) => sameWord(t[i + k], x)));
}

const badList = (v: unknown) => fail(`unknown list "${String(v)}"; lists are ${LISTS.join(", ")}`);

/** The same thing to buy, ignoring case and a simple plural: "egg" and "Eggs". */
function sameItem(a: string, b: string): boolean {
  const x = a.toLowerCase().split(/\s+/);
  const y = b.toLowerCase().split(/\s+/);
  return x.length === y.length && x.every((w, i) => sameWord(w, y[i]));
}

interface ItemRow {
  id: number;
  text: string;
}

async function openItems(ctx: ToolContext, list: ListName): Promise<ItemRow[]> {
  const rows = await ctx.db
    .prepare("SELECT id, text FROM list_items WHERE list = ?1 AND done = 0 ORDER BY id")
    .bind(list)
    .all<ItemRow>();
  return rows.results;
}

export const addItem: Tool = {
  name: "add_item",
  kind: "write",
  doc: 'add_item {"list": "groceries" | "chores", "items": ["milk", "eggs"]}',
  async run(args, ctx) {
    const list = normalizeList(args.list);
    if (!list) return badList(args.list);
    const asked = strList(args.items ?? args.item);
    const items = asked.filter((x, i) => asked.findIndex((y) => sameItem(x, y)) === i);
    if (items.length === 0) return fail("items is required");
    const open = await openItems(ctx, list);
    const onList = (item: string) => open.some((r) => sameItem(r.text, item));
    const fresh = items.filter((i) => !onList(i));
    const already = items.filter(onList);
    const ids: number[] = [];
    if (fresh.length) {
      const res = await ctx.db.batch<{ id: number }>(
        fresh.map((text) =>
          ctx.db
            .prepare("INSERT INTO list_items (list, text, added_by, created_at) VALUES (?1, ?2, ?3, ?4) RETURNING id")
            .bind(list, text, ctx.user.id, ctx.now),
        ),
      );
      for (const r of res) ids.push(r.results[0].id);
    }
    return {
      ok: true,
      list,
      added: fresh,
      ids,
      already_on_list: already,
      ...(already.length ? { needs_followup: true } : {}),
    };
  },
};

export const tickItem: Tool = {
  name: "tick_item",
  kind: "write",
  doc: 'tick_item {"list": "groceries" | "chores", "items": ["milk"]} (marks bought / done)',
  async run(args, ctx) {
    const list = normalizeList(args.list);
    if (!list) return badList(args.list);
    const wanted = strList(args.items ?? args.item);
    if (wanted.length === 0) return fail("items is required");
    const open = await openItems(ctx, list);
    const ticked: ItemRow[] = [];
    const notFound: string[] = [];
    const ambiguous: { item: string; matches: string[] }[] = [];
    for (const w of wanted) {
      const lw = w.toLowerCase();
      const remaining = open.filter((r) => !ticked.includes(r));
      const exact = remaining.filter((r) => r.text.toLowerCase() === lw);
      const partial = exact.length ? exact : remaining.filter((r) => containsWords(r.text, lw));
      if (partial.length === 1 || exact.length >= 1) ticked.push(partial[0]);
      else if (partial.length === 0) notFound.push(w);
      else ambiguous.push({ item: w, matches: partial.map((r) => r.text) });
    }
    if (ticked.length) {
      await ctx.db.batch(
        ticked.map((r) => ctx.db.prepare("UPDATE list_items SET done = 1 WHERE id = ?1").bind(r.id)),
      );
    }
    return {
      ok: true,
      list,
      ticked: ticked.map((r) => r.text),
      not_found: notFound,
      ambiguous,
      // Same thing, other spelling: "paal" when the list says "milk". The model can match it and tick again.
      ...(notFound.length ? { still_on_list: open.filter((r) => !ticked.includes(r)).map((r) => r.text) } : {}),
      ...(notFound.length || ambiguous.length ? { needs_followup: true } : {}),
    };
  },
};

export const showList: Tool = {
  name: "show_list",
  kind: "read",
  doc: 'show_list {"list": "groceries" | "chores"}',
  async run(args, ctx) {
    const list = normalizeList(args.list);
    if (!list) return badList(args.list);
    const items = await openItems(ctx, list);
    return { ok: true, list, items: items.map((r) => r.text) };
  },
};
