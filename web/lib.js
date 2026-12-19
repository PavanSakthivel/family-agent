// The parts of the app with no screen in them, so worker/test/web.test.ts can check them.

/** A pasted token without the quotes, spaces or line breaks that came along. Null when it can't be one. */
export function cleanToken(text) {
  const t = text.replace(/["'“”‘’\s]/g, "");
  return /^[A-Za-z0-9_-]{16,128}$/.test(t) ? t : null;
}

/** The saved {name, lang}, or null when it is missing or damaged. */
export function readMe(saved) {
  try {
    const me = JSON.parse(saved);
    return typeof me?.name === "string" && me.name ? me : null;
  } catch {
    return null;
  }
}

export const isIphone = (nav) => /iPhone|iPad|iPod/.test(nav.userAgent) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);

/** "milk, eggs" is two things to buy. */
export const splitItems = (text) => text.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);

/** The server takes 20 items at a time. */
export const inParts = (items, size = 20) => Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

export const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_m, k) => values[k]);

// The family is in India, so every time is shown in IST, also when a phone is set to another time zone.
const IST = 5.5 * 3600;
const istDate = (unix) => new Date((unix + IST) * 1000);
export const istDay = (unix) => istDate(unix).toISOString().slice(0, 10);

export function clock(unix) {
  const d = istDate(unix);
  const h = d.getUTCHours();
  return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** "Today", "Tomorrow", "Yesterday" or "Fri, 25 Dec", with the year when it isn't this one. */
export function dayLabel(unix, now, t, lang) {
  const day = istDay(unix);
  for (const [name, shift] of [["today", 0], ["tomorrow", 1], ["yesterday", -1]]) if (day === istDay(now + shift * 86400)) return t[name];
  return new Intl.DateTimeFormat(lang === "ta" ? "ta-IN" : "en-IN", {
    weekday: "short", day: "numeric", month: "short", timeZone: "UTC",
    ...(day.slice(0, 4) === istDay(now).slice(0, 4) ? {} : { year: "numeric" }),
  }).format(istDate(unix));
}

export const repeatLabel = (repeat, t) => (repeat.every === 1 ? t.every[repeat.unit] : fill(t.everyN[repeat.unit], { n: repeat.every }));

export function base64UrlToBytes(s) {
  return Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
}

export function sameBytes(a, b) {
  const x = new Uint8Array(a);
  return x.length === b.length && x.every((v, i) => v === b[i]);
}
