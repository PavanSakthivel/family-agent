#!/usr/bin/env node
// Makes the key pair that signs push notifications and stores it as the secret VAPID_KEY. It is never shown or saved to a file.
// Usage: npm run push:key -- --test     (or --remote for the live app)
// Only once per app: a new key breaks every device that already turned notifications on. --replace does it anyway.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const test = args.includes("--test");
const remote = args.includes("--remote");
if (test === remote || args.some((a) => !["--test", "--remote", "--replace"].includes(a))) {
  console.error("Usage: npm run push:key -- --test|--remote [--replace]");
  process.exit(1);
}
const workerDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const wrangler = resolve(workerDir, "node_modules", "wrangler", "bin", "wrangler.js");
if (!existsSync(wrangler)) {
  console.error("Wrangler is not installed yet. Run `npm install` in worker/ first.");
  process.exit(1);
}
const env = test ? "--env=test" : "--env=";
const run = (cmd, input) => execFileSync(process.execPath, [wrangler, ...cmd, env], { cwd: workerDir, input, encoding: "utf8", stdio: ["pipe", "pipe", "inherit"] });

try {
  if (run(["secret", "list"]).includes('"VAPID_KEY"') && !args.includes("--replace")) {
    console.log(`The ${test ? "test" : "live"} app already has a push key. Nothing was changed.`);
    process.exit(0);
  }
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey("jwk", pair.privateKey);
  run(["secret", "put", "VAPID_KEY"], JSON.stringify({ kty, crv, x, y, d }));
  console.log(`Done: the ${test ? "test" : "live"} app has its push key.`);
} catch (err) {
  console.error("Could not store the key:", err.message);
  process.exit(1);
}
