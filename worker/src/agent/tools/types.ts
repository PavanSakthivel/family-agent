import type { User } from "../../auth";

export interface ToolContext {
  db: D1Database;
  user: User;
  /** unix seconds, UTC */
  now: number;
  /** What the person just wrote, so a tool can refuse to act on a guess. */
  message?: string;
}

/** needs_followup: it ran, but not everything asked for happened, so the model must read the result before replying. */
export type ToolResult = ({ ok: true; needs_followup?: boolean } & Record<string, unknown>) | { ok: false; error: string };

export interface Tool {
  name: string;
  /** "write" tools change data; "read" tools only fetch it, so the model must see the result before replying. */
  kind: "read" | "write";
  /** One line for the system prompt: what it does and its JSON args. */
  doc: string;
  run(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult>;
}

export const fail = (error: string): ToolResult => ({ ok: false, error });

export function str(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/\s+/g, " ");
  return s ? s.slice(0, max) : null;
}

export function strList(v: unknown, max = 20): string[] {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
  return raw.map((x) => str(x, 100)).filter((x): x is string => !!x).slice(0, max);
}

export function int(v: unknown): number | null {
  const n = typeof v === "string" ? Number(v) : v;
  return typeof n === "number" && Number.isInteger(n) ? n : null;
}
