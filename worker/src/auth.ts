import type { Env } from "./env";

export interface User {
  id: number;
  name: string;
  lang: "en" | "ta";
  daily_limit: number | null;
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Reads `Authorization: Bearer <token>` and returns the matching user, or null. */
export async function authenticate(request: Request, env: Env): Promise<User | null> {
  const header = (request.headers.get("Authorization") ?? "").trim();
  const match = /^Bearer\s+([A-Za-z0-9_-]{16,128})$/i.exec(header);
  if (!match) return null;
  const hash = await sha256Hex(match[1]);
  return env.DB.prepare("SELECT id, name, lang, daily_limit FROM users WHERE token_hash = ?1")
    .bind(hash)
    .first<User>();
}
