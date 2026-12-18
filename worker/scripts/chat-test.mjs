// Chat with the test app from a terminal: node scripts/chat-test.mjs
// Another address, such as `wrangler dev`: set CHAT_URL=http://localhost:8787/api/chat
import { createInterface } from "node:readline";

const URL_CHAT = process.env.CHAT_URL ?? "https://family-agent-test.pavan-home.workers.dev/api/chat";
const rl = createInterface({ input: process.stdin, output: process.stdout });
let closed = false;
rl.on("close", () => (closed = true));
const ask = (prompt) => {
  if (closed) return; // piped input has ended; lines already read still get answered
  rl.setPrompt(prompt);
  rl.prompt();
};

let token = "";
ask("Paste your test login token, then press Enter: ");
for await (const line of rl) {
  const text = line.trim();
  if (!token) {
    token = text.replace(/^["']|["']$/g, "");
    if (/^[\w-]{32}$/.test(token)) {
      console.log("Ready. Type a message and press Enter. An empty line stops.");
      ask("You: ");
    } else {
      token = "";
      ask("That doesn't look like a token (32 characters). Paste it again: ");
    }
    continue;
  }
  if (!text) break;
  try {
    const res = await fetch(URL_CHAT, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ message: text }),
      signal: AbortSignal.timeout(60_000),
    });
    const data = await res.json();
    if (res.status === 401) {
      token = "";
      ask("The test app doesn't know that token. Paste it again: ");
      continue;
    }
    console.log(`Agent: ${data.reply ?? data.error ?? "no reply"}`);
  } catch (err) {
    console.log(`Could not reach the test app: ${err.message}`);
  }
  ask("You: ");
}
rl.close();
