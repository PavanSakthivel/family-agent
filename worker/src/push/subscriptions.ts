import type { Subscription } from "./webpush";

/** Devices per person. Keeps one cron run inside the free plan's 50 outside requests. */
export const MAX_DEVICES = 4;

/** Saves a browser for this person. The same browser signing up again, or for someone else, moves to them. */
export async function saveSubscription(db: D1Database, userId: number, s: Subscription, now: number): Promise<void> {
  await db.batch([
    db
      .prepare(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, created_at) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = ?1, p256dh = ?3, auth = ?4, created_at = ?5`,
      )
      .bind(userId, s.endpoint, s.p256dh, s.auth, now),
    db
      .prepare(
        `DELETE FROM push_subscriptions WHERE user_id = ?1 AND id NOT IN (
           SELECT id FROM push_subscriptions WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ${MAX_DEVICES})`,
      )
      .bind(userId),
  ]);
}

export async function removeSubscription(db: D1Database, userId: number, endpoint: string): Promise<void> {
  await db.prepare("DELETE FROM push_subscriptions WHERE user_id = ?1 AND endpoint = ?2").bind(userId, endpoint).run();
}
