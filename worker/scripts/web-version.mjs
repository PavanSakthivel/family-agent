#!/usr/bin/env node
// Stamps web/sw.js with a fingerprint of the app's files. Phones keep the saved app until that changes,
// so run this after every change in web/: npm run web:version   (deploying checks it with --check)
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const file = (path) => fileURLToPath(new URL(`../../web${path === "/" ? "/index.html" : path}`, import.meta.url));
const sw = readFileSync(file("/sw.js"), "utf8");
const shell = JSON.parse(/const SHELL = (\[[^\]]*\])/.exec(sw)[1]);
// The same sum as version() in sw.js. \r is left out because Git on Windows adds it.
const text = shell.filter((path) => !path.endsWith(".png")).map((path) => `${path}\n${readFileSync(file(path), "utf8").replaceAll("\r", "")}\n`);
const version = createHash("sha256").update(text.join("")).digest("hex").slice(0, 12);
const stamped = sw.replace(/const VERSION = "\w*"/, `const VERSION = "${version}"`);

if (stamped === sw) console.log(`web/sw.js is up to date (${version}).`);
else if (process.argv.includes("--check")) {
  console.error("The app's files changed, but web/sw.js still has the old version, so phones would keep the old app.\nRun: npm run web:version");
  process.exit(1);
} else {
  writeFileSync(file("/sw.js"), stamped);
  console.log(`web/sw.js is now version ${version}.`);
}
