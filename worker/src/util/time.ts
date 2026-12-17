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
