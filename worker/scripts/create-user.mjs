#!/usr/bin/env node
// Creates a family member and prints their login token ONCE. Only the SHA-256 hash is stored.
// Usage: npm run user:add -- "Hema" ta --called=Amma --remote
// --called is what the others call them, so "remind amma" reaches them (several: --called=Amma,Mom)
//    (lang: en | ta; --local is the default, --test is the test app)
// Lost a token? npm run user:add -- "Pavan" --new-token --test   (their old token stops working; everything else stays)
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ALLOWED_FLAGS = new Set(["--local", "--remote", "--test"]);
const args = process.argv.slice(2);
const calledArg = args.find((a) => a.startsWith("--called="));
const called = calledArg?.slice("--called=".length).trim() || null;
const newToken = args.includes("--new-token");
const flags = args.filter((a) => a.startsWith("--") && a !== calledArg && a !== "--new-token");
const unknownFlags = flags.filter((f) => !ALLOWED_FLAGS.has(f));
if (unknownFlags.length > 0) {
  console.error(`Unknown option(s): ${unknownFlags.join(", ")}`);
  console.error('Usage: npm run user:add -- "<Name>" [en|ta] [--called=Amma] [--new-token] [--local|--remote|--test]');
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
  console.error('Usage: npm run user:add -- "<Name>" [en|ta] [--called=Amma] [--new-token] [--local|--remote|--test]');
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
if (newToken && (positional.length > 1 || called)) {
  console.error("--new-token only changes the token: pass just the name and --local, --remote or --test.");
  process.exit(1);
}
const sql = newToken
  ? `UPDATE users SET token_hash = '${hash}' WHERE name = '${sqlName}' RETURNING name;`
  : `INSERT INTO users (name, token_hash, lang, called, created_at) VALUES ('${sqlName}', '${hash}', '${lang}', ${called ? `'${called.replace(/'/g, "''")}'` : "NULL"}, ${now});`;

let out;
try {
  out = execFileSync(
    process.execPath,
    [
      wranglerBin,
      "d1",
      "execute",
      ...(test ? ["family-agent-test-db", "--env", "test", "--remote"] : ["family-agent-db", remote ? "--remote" : "--local"]),
      "--json",
      "--command",
      sql,
    ],
    { cwd: workerDir, stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" },
  );
} catch (err) {
  if (err && typeof err === "object" && "stdout" in err && err.stdout) {
    process.stderr.write(err.stdout);
  }
  process.exit(1);
}

const where = test ? "test" : remote ? "remote" : "local";
if (newToken) {
  let found = 1; // if the answer can't be read, the token may have changed already, so show it
  try {
    found = JSON.parse(out)[0].results.length;
  } catch {
    console.error("Could not read Wrangler's answer. Try the token below before relying on it.");
  }
  if (found === 0) {
    console.error(`Nobody called "${name}" is in the ${where} database. Nothing was changed.`);
    process.exit(1);
  }
  console.log(`\nNew token for ${name} (${where} database). The old one no longer works.`);
} else console.log(`\nCreated ${name}${called ? `, called ${called}` : ""} (${lang}, ${where} database).`);
console.log(`Token (shown once, store it in a password manager):\n\n  ${token}\n`);
