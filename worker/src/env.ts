export interface Env {
  DB: D1Database;
  AI?: Ai;
  ALLOWED_ORIGIN: string;
  DAILY_LIMIT: string;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
  GEMINI_MODEL: string;
  GROQ_MODEL: string;
  OPENROUTER_MODEL: string;
  WORKERS_AI_MODEL: string;
}
