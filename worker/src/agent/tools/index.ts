import { addExpense, expenseSummary } from "./expenses";
import { addItem, showList, tickItem } from "./lists";
import { forget, recall, remember } from "./notes";
import { addReminder, cancelReminder, listReminders, updateReminder } from "./reminders";
import type { Tool, ToolContext, ToolResult } from "./types";

export const TOOLS: Tool[] = [
  addReminder,
  listReminders,
  cancelReminder,
  updateReminder,
  addItem,
  tickItem,
  showList,
  addExpense,
  expenseSummary,
  remember,
  recall,
  forget,
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

export function getTool(name: string): Tool | undefined {
  return BY_NAME.get(name);
}

/** Runs one tool call; never throws, so one bad call can't lose the others' results. */
export async function runTool(name: string, args: unknown, ctx: ToolContext): Promise<ToolResult> {
  const tool = BY_NAME.get(name);
  if (!tool) return { ok: false, error: `unknown tool "${name}"` };
  const a = args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
  try {
    return await tool.run(a, ctx);
  } catch (err) {
    console.error(`tool ${name} failed:`, err);
    return { ok: false, error: "internal error; it may not have been saved" };
  }
}

export type { Tool, ToolContext, ToolResult } from "./types";
