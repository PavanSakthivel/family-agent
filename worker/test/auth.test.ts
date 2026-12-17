import { describe, expect, it, vi } from "vitest";
import { authenticate, sha256Hex, type User } from "../src/auth";
import type { Env } from "../src/env";

function makeEnv(firstResult: User | null) {
  const first = vi.fn(async () => firstResult);
  const bind = vi.fn(() => ({ first }));
  const prepare = vi.fn(() => ({ bind }));
  const env = { DB: { prepare } as unknown as D1Database } as Env;
  return { env, prepare, bind, first };
}

describe("auth", () => {
  it("hashes tokens as lowercase 64-char SHA-256 hex", async () => {
    const hash = await sha256Hex("abc");
    expect(hash).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });

  it("rejects missing or malformed Authorization headers without querying D1", async () => {
    const { env, prepare } = makeEnv({ id: 1, name: "Pavan", lang: "en", daily_limit: null });
    for (const header of [null, "", "Basic abc", "Bearer short", "Bearer bad!char$1234567890"]) {
      const headers = header === null ? undefined : { Authorization: header };
      const req = new Request("https://example.com/api/chat", { headers });
      expect(await authenticate(req, env)).toBeNull();
    }
    expect(prepare).not.toHaveBeenCalled();
  });

  it("accepts case-insensitive Bearer tokens and looks up their SHA-256 hash", async () => {
    const user: User = { id: 2, name: "Amma", lang: "ta", daily_limit: null };
    const { env, bind } = makeEnv(user);
    const token = "a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p6";
    const req = new Request("https://example.com/api/chat", {
      headers: { Authorization: `bearer ${token}` },
    });

    expect(await authenticate(req, env)).toEqual(user);
    expect(bind).toHaveBeenCalledWith(await sha256Hex(token));
  });
});
