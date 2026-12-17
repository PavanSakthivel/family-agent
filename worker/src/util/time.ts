export const IST_OFFSET_SECONDS = 5.5 * 3600;

/** 'YYYY-MM-DD' of the IST calendar day for a unix time in seconds. */
export function istDay(unixSeconds: number): string {
  return new Date((unixSeconds + IST_OFFSET_SECONDS) * 1000).toISOString().slice(0, 10);
}

/** Human-readable IST time, e.g. "Tue 15 Dec 2026, 11:07 IST". */
export function formatIst(unixSeconds: number): string {
  const d = new Date((unixSeconds + IST_OFFSET_SECONDS) * 1000);
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${days[d.getUTCDay()]} ${d.getUTCDate()} ${months[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm} IST`;
}

export function nowSeconds(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Parses an IST wall-clock time, "YYYY-MM-DD HH:MM" (or with a "T"), into unix seconds UTC.
 * Returns null for anything malformed or not a real calendar time (e.g. 2026-02-30).
 */
export function istToUnix(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
  const ms = Date.UTC(y, mo - 1, d, h, mi);
  const back = new Date(ms);
  if (back.getUTCFullYear() !== y || back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d) return null;
  return ms / 1000 - IST_OFFSET_SECONDS;
}

/** "YYYY-MM-DD HH:MM" in IST: the same format istToUnix reads. */
export function unixToIst(unixSeconds: number): string {
  return new Date((unixSeconds + IST_OFFSET_SECONDS) * 1000).toISOString().slice(0, 16).replace("T", " ");
}

/** [start, end) unix seconds of an IST calendar month, "YYYY-MM". Null if malformed. */
export function istMonthRange(month: string): [number, number] | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const start = Date.UTC(y, mo - 1, 1) / 1000 - IST_OFFSET_SECONDS;
  const end = Date.UTC(y, mo, 1) / 1000 - IST_OFFSET_SECONDS;
  return [start, end];
}
