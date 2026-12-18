import { IST_OFFSET_SECONDS } from "./time";

export interface Series {
  first_due_at: number;
  repeat_unit: "day" | "week" | "month" | "year";
  repeat_every: number;
}

const DAY = 86400;

/**
 * When occurrence n of a series is due. Always counted from the first one, in IST, so the 31st goes
 * 31 Jan, 28 Feb, 31 Mar instead of drifting to the 28th. A month that is too short uses its last day.
 */
export function occurrenceDue(s: Series, n: number): number {
  const step = n * s.repeat_every;
  if (s.repeat_unit === "day") return s.first_due_at + step * DAY;
  if (s.repeat_unit === "week") return s.first_due_at + step * 7 * DAY;
  const first = new Date((s.first_due_at + IST_OFFSET_SECONDS) * 1000);
  const months = first.getUTCFullYear() * 12 + first.getUTCMonth() + step * (s.repeat_unit === "year" ? 12 : 1);
  const year = Math.floor(months / 12);
  const month = months % 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const midnight = Date.UTC(year, month, Math.min(first.getUTCDate(), lastDay)) / 1000;
  return midnight + ((s.first_due_at + IST_OFFSET_SECONDS) % DAY) - IST_OFFSET_SECONDS;
}

/** The first occurrence after `current` that is still in the future, so an outage sends one late push, not many. */
export function nextOccurrence(s: Series, current: number, now: number): { occurrence: number; dueAt: number } {
  let n = current + 1;
  while (occurrenceDue(s, n) <= now) n++;
  return { occurrence: n, dueAt: occurrenceDue(s, n) };
}
