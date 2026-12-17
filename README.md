# Family Agent

A $0 Tamil/English family assistant on free cloud tiers. One Cloudflare Worker is the backend; a PWA (M4) is the front end. Full plan: [docs/MVP_PLAN.md](docs/MVP_PLAN.md). Database: [docs/SCHEMA.md](docs/SCHEMA.md).

## Status

| Milestone | State |
| --- | --- |
| M0 Accounts and skeleton | Code done. Needs your accounts and a deploy (steps below). |
| M1 Auth and LLM router | Code done and tested locally. Needs your API keys. |
| M2 to M7 | Not started |

What works now:

- `GET /health` answers `ok`.
- `POST /api/chat` with `Authorization: Bearer <token>` and `{"message": "..."}` returns `{"reply", "provider", "failedProviders"}`, where `failedProviders` lists the providers that failed or were skipped before one answered.
- Wrong or missing token: 401. Empty message: 400. Every provider down: 503 with a friendly reply in the user's language.
- Failover order: Gemini, Groq, OpenRouter (`:free`), then Workers AI. Any error or a 15 second wait moves to the next. A missing key skips that provider.
- CORS only for `ALLOWED_ORIGIN`.

## One-time setup (on your laptop, about 30 minutes)

You need Node.js 20 or later. No payment card anywhere.

1. **Accounts and keys** (all free, no billing):
   - Cloudflare: <https://dash.cloudflare.com/sign-up>
   - Gemini key: <https://aistudio.google.com/apikey> (do not attach a billing project)
   - Groq key: <https://console.groq.com/keys>
   - OpenRouter key: <https://openrouter.ai/settings/keys> (only `:free` models are used)

2. **Install and log in**
   ```bash
   cd worker
   npm install
   npx wrangler login
   ```

3. **Create the database**, then paste the printed `database_id` into `worker/wrangler.jsonc`:
   ```bash
   npx wrangler d1 create family-agent-db
   npm run db:migrate:remote
   ```

4. **Add the keys as secrets** (each command prompts; keys never go in files):
   ```bash
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put GROQ_API_KEY
   npx wrangler secret put OPENROUTER_API_KEY
   ```

5. **Deploy and create your login**
   ```bash
   npm run deploy                       # prints https://family-agent.<you>.workers.dev
   npm run user:add -- "Pavan" en --remote   # prints your token once
   ```

6. **Check it from your phone** (PC can be off):
   - Open `https://family-agent.<you>.workers.dev/health`: it should say `ok`.
   - From the laptop:
     ```bash
     curl -X POST https://family-agent.<you>.workers.dev/api/chat \
       -H "Authorization: Bearer <your token>" \
       -H "Content-Type: application/json" \
       -d '{"message":"வணக்கம், நீ யார்?"}'
     ```
   - M1 done check: a wrong token gets 401, and after `npx wrangler secret delete GEMINI_API_KEY` you still get a reply from Groq (put the key back after).

## Daily development

```bash
cd worker
cp .dev.vars.example .dev.vars   # add keys for local testing
npm run db:migrate:local
npm run user:add -- "Pavan" en   # local token
npm run dev                      # http://localhost:8787
npm test                         # router and IST time tests
npm run typecheck
```

`wrangler dev` needs `wrangler login` for the Workers AI binding, because Workers AI always runs on Cloudflare.

## Settings you can change without code

In `worker/wrangler.jsonc` under `vars`:

- `GEMINI_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL`, `WORKERS_AI_MODEL`: swap a model when a free tier changes.
- `DAILY_LIMIT`: per-person chats a day (used from M7). Set to 50 to fit the free LLM quotas.
- `ALLOWED_ORIGIN`: the PWA address once it exists (M4).
