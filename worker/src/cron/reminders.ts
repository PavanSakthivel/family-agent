import { MAX_DEVICES } from "../push/subscriptions";
import type { SendResult, Subscription } from "../push/webpush";
import { nextOccurrence, type Series } from "../util/repeat";
import { IST_OFFSET_SECONDS, istDay, unixToIst } from "../util/time";

/** Per run: 6 reminders x 4 devices x 2 tries is 48 of the free plan's 50 outside requests. The rest go a minute later. */
const MAX_PER_RUN = 6;
const STUCK_SECONDS = 600;
const LATE_SECONDS = 300;

interface DueRow extends Partial<Series> {
  id: number;
  text: string;
  due_at: number;
  recipient_id: number;
  created_by: number;
  from_name: string;
  lang: "en" | "ta";
  series_id: number | null;
  occurrence: number;
}

export type Send = (sub: Subscription, payload: string) => Promise<SendResult>;

function clock(t: number): string {
  const [h, m] = unixToIst(t).slice(11).split(":").map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}

/** What the phone shows. `tag` is the reminder's id, so if one ever arrives twice it replaces itself. */
export function notification(r: Pick<DueRow, "id" | "text" | "due_at" | "recipient_id" | "created_by" | "from_name" | "lang">, now: number): string {
  const late = now - r.due_at > LATE_SECONDS;
  const day = istDay(r.due_at) === istDay(now) ? "" : `${unixToIst(r.due_at).slice(8, 10)}/${unixToIst(r.due_at).slice(5, 7)} `;
  const time = `${day}${clock(r.due_at)}`;
  return JSON.stringify({
    title: r.created_by === r.recipient_id ? r.text : `${r.from_name}: ${r.text}`,
    body: !late ? time : r.lang === "ta" ? `தாமதம்: ${time} மணிக்கு வந்திருக்கணும்` : `Late: this was for ${time}`,
    tag: `reminder-${r.id}`,
  });
}

/**
 * One cron run: sends every reminder that is due, each exactly once. A row is claimed (pending -> sending) before its
 * push goes out, and the next repeat is created in the same transaction, so neither a second run nor a crash can
 * send it twice or end the series.
 */
export async function runReminders(db: D1Database, now: number, send: Send): Promise<{ sent: number; failed: number }> {
  // Never back to pending: the push may already have gone out.
  await db
    .prepare("UPDATE reminders SET status = 'failed', error = 'stuck in sending' WHERE status = 'sending' AND claimed_at < ?1")
    .bind(now - STUCK_SECONDS)
    .run();
  const due = await db
    .prepare(
      `SELECT r.id, r.text, r.due_at, r.recipient_id, r.created_by, r.series_id, r.occurrence,
              c.name AS from_name, u.lang, s.first_due_at, s.repeat_unit, s.repeat_every
       FROM reminders r
       JOIN users u ON u.id = r.recipient_id
       JOIN users c ON c.id = r.created_by
       LEFT JOIN reminder_series s ON s.id = r.series_id
       WHERE r.status = 'pending' AND r.due_at <= ?1
       ORDER BY r.due_at LIMIT ${MAX_PER_RUN}`,
    )
    .bind(now)
    .all<DueRow>();
  // One at a time: if Cloudflare cuts the run off (the free plan allows 10 ms of processor time), only the one
  // being sent is affected, and the others are still pending for the next minute.
  const results: (boolean | null)[] = [];
  for (const r of due.results) {
    results.push(
      await deliver(db, r, now, send).catch((err) => {
        console.error(`reminder ${r.id} failed:`, err); // left in 'sending' at worst; the next runs mark it failed
        return false;
      }),
    );
  }
  return { sent: results.filter((r) => r === true).length, failed: results.filter((r) => r === false).length };
}

/** True when sent, false when it failed, null when another run had it. */
async function deliver(db: D1Database, r: DueRow, now: number, send: Send): Promise<boolean | null> {
  // Before claiming: if this read fails, the reminder is still pending and goes out a minute later.
  const subs = await db
    .prepare(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC LIMIT ${MAX_DEVICES}`)
    .bind(r.recipient_id)
    .all<Subscription & { id: number }>();
  const claim = [
    // due_at too: someone may have moved the reminder since it was read.
    db
      .prepare("UPDATE reminders SET status = 'sending', claimed_at = ?1 WHERE id = ?2 AND status = 'pending' AND due_at = ?3 RETURNING id, text")
      .bind(now, r.id, r.due_at),
  ];
  if (r.series_id !== null) {
    const next = nextOccurrence(r as Series, r.occurrence, now);
    claim.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO reminders (created_by, recipient_id, text, due_at, series_id, occurrence, created_at)
           SELECT s.created_by, s.recipient_id, s.text, ?3, s.id, ?4, ?1
           FROM reminders r JOIN reminder_series s ON s.id = r.series_id
           WHERE r.id = ?2 AND r.status = 'sending' AND r.claimed_at = ?1
             AND s.active = 1 AND (s.until_at IS NULL OR ?3 <= s.until_at)`,
        )
        .bind(now, r.id, next.dueAt, next.occurrence),
    );
  }
  const [claimed] = await db.batch<{ id: number; text: string }>(claim);
  if (claimed.results.length === 0) return null;

  const payload = notification({ ...r, text: claimed.results[0].text }, now);
  const results = await Promise.all(subs.results.map(async (s) => ({ id: s.id, r: await send(s, payload) })));

  const ok = results.some((x) => x.r.ok);
  const errors = results.flatMap((x) => (x.r.ok ? [] : [x.r.error]));
  const error = ok ? null : (errors.join("; ") || "no device has notifications turned on").slice(0, 300);
  await db.batch([
    db
      .prepare("UPDATE reminders SET status = ?1, sent_at = ?2, error = ?3 WHERE id = ?4 AND status = 'sending'")
      .bind(ok ? "sent" : "failed", ok ? now : null, error, r.id),
    ...results
      .filter((x) => !x.r.ok && x.r.expired)
      .map((x) => db.prepare("DELETE FROM push_subscriptions WHERE id = ?1").bind(x.id)),
  ]);
  return ok;
}

const CHAT_DAYS = 30;
const USAGE_DAYS = 90;

/** True for the one run a day, at 03:00 IST, that also cleans up. */
export function isCleanupTime(now: number): boolean {
  return Math.floor(((now + IST_OFFSET_SECONDS) % 86400) / 60) === 3 * 60;
}

/** Private chat doesn't pile up: 30 days of it, and 90 days of usage counts. Facts, lists and expenses stay. */
export async function cleanUp(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db.prepare("DELETE FROM chat_messages WHERE created_at < ?1").bind(now - CHAT_DAYS * 86400),
    db.prepare("DELETE FROM usage_daily WHERE day < ?1").bind(istDay(now - USAGE_DAYS * 86400)),
  ]);
}
