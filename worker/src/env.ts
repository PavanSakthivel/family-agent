export interface Env {
  DB: D1Database;
  AI?: Ai;
  /** Other websites that may call the API, separated by commas. The app itself is on the same address and needs none. */
  ALLOWED_ORIGIN: string;
  DAILY_LIMIT: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  /** Signs push notifications: a P-256 key pair as JSON, made by `npm run push:key`. */
  VAPID_KEY?: string;
  /** Who push services can contact about our notifications: an https or mailto address. */
  VAPID_SUBJECT?: string;
  GEMINI_MODEL: string;
  GROQ_MODEL: string;
  OPENROUTER_MODEL: string;
  WORKERS_AI_MODEL: string;
}
