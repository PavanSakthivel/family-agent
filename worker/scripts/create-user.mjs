#!/usr/bin/env node
// Creates a family member and prints their login token ONCE. Only the SHA-256 hash is stored.
// Usage: npm run user:add -- "Hema" ta --called=Amma --remote
// --called is what the others call them, so "remind amma" reaches them (several: --called=Amma,Mom)
//    (lang: en | ta; --local is the default, --test is the test app)
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_FLAGS = new Set(["--local", "--remote", "--test"]);
const args = process.argv.slice(2);
const calledArg = args.find((a) => a.startsWith("--called="));
const called = calledArg?.slice("--called=".length).trim() || null;
const flags = args.filter((a) => a.startsWith("--") && a !== calledArg);
const unknownFlags = flags.filter((f) => !ALLOWED_FLAGS.has(f));
if (unknownFlags.length > 0) {
  console.error(`Unknown option(s): ${unknownFlags.join(", ")}`);
  console.error('Usage: npm run user:add -- "<Name>" [en|ta] [--called=Amma] [--local|--remote|--test]');
  process.exit(1);
}

const test = flags.includes("--test");
const remote = flags.includes("--remote");
if (new Set(flags).size > 1) {
  console.error("Pass only one of --local, --remote and --test.");
  process.exit(1);
}

const positional = args.filter((a) => !a.startsWith("--"));
const name = positional[0]?.trim();
const lang = positional[1] ?? "en";

if (!name || positional.length > 2 || !["en", "ta"].includes(lang)) {
  console.error('Usage: npm run user:add -- "<Name>" [en|ta] [--called=Amma] [--local|--remote|--test]');
  process.exit(1);
}

const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wranglerBin = resolve(workerDir, "node_modules", "wrangler", "bin", "wrangler.js");
if (!existsSync(wranglerBin)) {
  console.error("Wrangler is not installed yet. Run `npm install` in worker/ first.");
  process.exit(1);
}

const token = randomBytes(24).toString("base64url");
const hash = createHash("sha256").update(token).digest("hex");
const sqlName = name.replace(/'/g, "''");
const now = Math.floor(Date.now() / 1000);
const sql = `INSERT INTO users (name, token_hash, lang, called, created_at) VALUES ('${sqlName}', '${hash}', '${lang}', ${called ? `'${called.replace(/'/g, "''")}'` : "NULL"}, ${now});`;

try {
  execFileSync(
    process.execPath,
    [
      wranglerBin,
      "d1",
      "execute",
      ...(test ? ["family-agent-test-db", "--env", "test", "--remote"] : ["family-agent-db", remote ? "--remote" : "--local"]),
      "--command",
      sql,
    ],
    { cwd: workerDir, stdio: ["ignore", "pipe", "inherit"] },
  );
} catch (err) {
  if (err && typeof err === "object" && "stdout" in err && err.stdout) {
    process.stderr.write(err.stdout);
  }
  process.exit(1);
}

console.log(`\nCreated ${name}${called ? `, called ${called}` : ""} (${lang}, ${test ? "test" : remote ? "remote" : "local"} database).`);
console.log(`Token (shown once, store it in a password manager):\n\n  ${token}\n`);
