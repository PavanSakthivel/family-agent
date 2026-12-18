// A small D1 stand-in backed by Node's built-in SQLite, with the real migrations applied.
// Tests then check the actual rows the tools write.
import migration from "../../migrations/0001_init.sql?raw";
import migration2 from "../../migrations/0002_user_called.sql?raw";
import migration3 from "../../migrations/0003_notes.sql?raw";
import type { User } from "../../src/auth";

// Loaded by a computed name so the Workers-only tsconfig doesn't need Node's types.
const { DatabaseSync } = (await import(/* @vite-ignore */ "node:" + "sqlite")) as any;

type Row = Record<string, unknown>;

function clean(v: unknown): unknown {
  if (v === undefined) return null;
  if (typeof v === "boolean") return v ? 1 : 0;
  return v;
}

export interface TestDb {
  db: D1Database;
  /** Raw SQL for assertions. */
  rows<T = Row>(sql: string, ...params: unknown[]): T[];
  addUser(name: string, lang?: "en" | "ta", tokenHash?: string): User;
}

export function makeDb(): TestDb {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(migration);
  sqlite.exec(migration2);
  sqlite.exec(migration3);

  const exec = (sql: string, params: unknown[]): D1Result<Row> => {
    const stmt = sqlite.prepare(sql);
    const p = params.map(clean);
    if (/^\s*(select|with)\b/i.test(sql) || /\breturning\b/i.test(sql)) {
      const results = (stmt.all(...p) as Row[]).map((r) => ({ ...r }));
      return { results, success: true, meta: {} as any };
    }
    const info = stmt.run(...p);
    return { results: [], success: true, meta: { changes: Number(info.changes), last_row_id: Number(info.lastInsertRowid) } as any };
  };

  const makeStmt = (sql: string, params: unknown[] = []): any => ({
    sql,
    params,
    bind: (...args: unknown[]) => makeStmt(sql, args),
    first: async (col?: string) => {
      const r = exec(sql, params).results[0] ?? null;
      return r && col ? (r[col] ?? null) : r;
    },
    all: async () => exec(sql, params),
    run: async () => exec(sql, params),
    raw: async () => exec(sql, params).results.map((r) => Object.values(r)),
  });

  const db = {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: { sql: string; params: unknown[] }[]) => {
      sqlite.exec("BEGIN");
      try {
        const out = stmts.map((s) => exec(s.sql, s.params));
        sqlite.exec("COMMIT");
        return out;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  } as unknown as D1Database;

  return {
    db,
    rows: (sql, ...params) => (sqlite.prepare(sql).all(...params.map(clean)) as Row[]).map((r) => ({ ...r })) as any,
    addUser(name, lang = "en", tokenHash = `hash-${name}`) {
      const r = sqlite
        .prepare("INSERT INTO users (name, token_hash, lang, created_at) VALUES (?1, ?2, ?3, 0) RETURNING id")
        .get(name, tokenHash, lang) as { id: number };
      return { id: Number(r.id), name, lang, daily_limit: null };
    },
  };
}
