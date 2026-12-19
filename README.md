# Family Agent

A $0 Tamil/English family assistant on free cloud tiers. One Cloudflare Worker is the backend and serves the app (`web/`), which installs to a phone's Home Screen. Full plan: [docs/MVP_PLAN.md](docs/MVP_PLAN.md). Database: [docs/SCHEMA.md](docs/SCHEMA.md).

## Status

| Milestone | State |
| --- | --- |
| M0 Accounts and skeleton | Done and live on Cloudflare's free tier (Dec 17, 2026) |
| M1 Auth and LLM router | Done and live (Dec 17, 2026). 30 unit tests pass, typecheck clean. |
| M2 Agent and tools | Live (Dec 18, 2026), checked in English and Tamil: 229 unit tests pass. Tanglish, spoken-reply text and memory are merged and checked on the test app, not deployed live yet. |
| M3 Reminder delivery | Built, not live yet: 279 unit tests pass. On the test app, a one-off and a daily reminder reached an iPhone; a second person's phone is still to be checked. |
| M4 Installable app | Merged and running on the test app, not live yet: 308 unit tests pass. Still to be checked on an iPhone and an Android phone. |
| M5 to M7 | Not started |

The Worker runs on `*.workers.dev`, so it answers with the PC off. Live checks on Dec 17, 2026:

- `/health` returns `ok`.
- A wrong token gets 401.
- A real chat is answered by Gemini.
- With the Gemini key removed, Groq answers instead.

What works now:

- `GET /health` answers `ok`.
- `POST /api/chat` with `Authorization: Bearer <token>` and `{"message": "..."}` returns `{"reply", "provider", "failedProviders"}`, where `failedProviders` lists the providers that failed or were skipped before one answered. A provider with no key is left out of that list.
- Wrong or missing token: 401. Token format is checked first (16 to 128 URL-safe characters). Empty message: 400. Body over 16 KB: rejected. Every provider down: 503 with a friendly reply in the user's language.
- Other websites can't call the API unless they are in `ALLOWED_ORIGIN` (a comma-separated list, empty by default).

### LLM fallback

Providers are tried in this order:

1. Groq (`openai/gpt-oss-120b`): fastest, but its free tier allows about 4 LLM calls a minute and 100 a day for this app
2. Gemini (`gemini-3.5-flash-lite`)
3. OpenRouter (`google/gemma-4-31b-it:free`, `:free` models only)
4. Workers AI (`@cf/google/gemma-4-26b-a4b-it`, free daily neurons, no key needed)

Each try gets 10 seconds, and any error moves to the next. The providers before the last share a 25 second budget; once it is used up the rest are skipped (`skipped: time budget used up`). Workers AI, the last resort, always gets its full 10 seconds, so a reply takes at most about 35 seconds. A missing or blank key skips that provider.

### M2: agent and tools

`POST /api/chat` now acts on what you say. The reply JSON also has `actions`, e.g. `[{"tool": "add_expense", "ok": true}]`, and the body can carry `"source": "pwa" | "voice"`.

- **Fast paths, no LLM** (`src/agent/prefilter.ts`): "add milk and eggs", "show groceries", "bought milk", "spent 450 on vegetables", and Tamil ones such as "பால் மற்றும் முட்டை சேர்", "மளிகை லிஸ்ட் காட்டு", "பால் வாங்கியாச்சு", "காய்கறிக்கு 450 ரூபாய் செலவு". These save the daily LLM quota.
- **Tanglish** (`src/agent/tanglish.ts`): Tamil in English letters works in the same fast paths ("milk um egg um add pannu", "grocery list kaattu", "milk vaangiten", "kaikari ku 450 selavu") and gets Tanglish replies. Other Tanglish goes to the LLM, which is told common words and spellings.
- **Voice replies** (`src/agent/speech.ts`): with `"source": "voice"` the response also has `speech`, e.g. `{"text": "இன்னும் வரல.", "lang": "ta-IN"}`. The screen shows Tanglish, but the phone should read out `speech.text` with a voice for `speech.lang`, because text-to-speech voices mispronounce Tanglish in English letters.
- **Everything else goes to the LLM** (`src/agent/agent.ts`), which answers in JSON tool calls. A save can be confirmed in the same call; reading a list or a summary takes a second call. At most 3 LLM calls per message. If the LLM fails after something was saved, the reply still says what was saved.
- **Tools** (`src/agent/tools/`): `add_reminder` (for me, a family member by name, several names, or everyone; optional repeat every N days, weeks, months or years), `list_reminders`, `update_reminder` ("make it 7 instead"), `cancel_reminder`, `add_item`, `tick_item`, `show_list`, `add_expense`, `expense_summary`, `remember`, `recall`, `forget`.
- **History**: every turn is saved in `chat_messages`; the last 10 messages (plus their tool results) go with each request. History is private to each person.
- Times are given to the model in IST with the next 7 dates, and stored in UTC. Money is stored in paise. Tamil expense words such as காய்கறி are stored as English categories so monthly totals group together.
- **Memory** (`src/agent/notes.ts`, table `notes`): "car key drawer la iruku, nyabagam vechuko" is saved with `remember`, changed or removed with `remember`/`forget`, and looked up with `recall`. Facts are private to the person unless they ask to share them with the family. Facts that fit the message, and the newest few, go with each LLM request. Bank PINs, passwords, OTPs, and card or Aadhaar numbers are refused.
- Two schema changes: `0003_notes.sql` adds `notes`, and `0002_user_called.sql` adds `users.called`, what the others call someone ("Amma"). Run `npm run db:migrate:remote` before deploying them live.
- A reminder for someone without a login is saved for the person writing, to pass it on ("Amma: lock the door").

Tests run against a real in-memory SQLite with the real migrations (`test/helpers/d1.ts`), so they check the actual rows.

### M3: how reminders reach a phone

- A job runs every minute (`triggers.crons` in `wrangler.jsonc`, code in `src/cron/reminders.ts`). It claims each due reminder before sending, so overlapping runs or a crash can't send one twice, and creates the next repeat in the same transaction. It sends one at a time, at most 6 a minute, to fit the free plan's limits (10 ms of processor time, 50 outside requests); the rest go a minute later.
- After an outage, an overdue reminder arrives once, marked late, and a repeat moves on to its next future time. A send stuck for 10 minutes is marked `failed`, never resent.
- At 03:00 IST the same job deletes chat older than 30 days and usage counts older than 90 days. Saved facts, lists and expenses stay.
- `src/push/webpush.ts` encrypts and signs notifications with WebCrypto, no library, and is tested against the example in RFC 8291. Google, Apple or Mozilla only relay encrypted text.
- `GET /api/push/key`, `POST /api/push/subscribe` and `POST /api/push/unsubscribe` are what the app uses to sign a phone up. Each person can have up to 4 devices.
- **One-time setup per app:** `npm run push:key -- --test` (or `--remote` for live) makes the signing key and stores it as the secret `VAPID_KEY`. Without it, reminders wait instead of failing.
- **Trying it:** open the test app on the phone and turn notifications on (see M4).

### M4: the app

- Plain HTML, CSS and JavaScript in `web/`, with no build step. `assets` in `wrangler.jsonc` makes the Worker serve it, so the app and the API share one address: `https://family-agent-test.<you>.workers.dev` for testing and `https://family-agent.<you>.workers.dev` for live. One deploy ships both. Serving these files is free and doesn't count toward the request limit.
- The plan had a separate Cloudflare Pages site. That needed access for a second address, `family-agent.pages.dev` belongs to someone else, and Cloudflare now points new Pages sites to Workers.
- **iPhone:** open the address in Safari, tap Share, then Add to Home Screen, open Family from the Home Screen, and sign in there. The Home Screen app doesn't share a login with Safari, so the app asks for the install first. **Android:** open it in Chrome, sign in, then tap the round button at the top and Install.
- **Chat** opens with your last 50 messages. **Lists** can be added to and ticked; a ticked item stays visible until the list is opened again, so a wrong tap can be undone. **Reminders** shows the ones for you and the ones you set for others, and can cancel them. New ones are made in Chat.
- The screens come in English, Tanglish and Tamil (`web/strings.js`). Someone whose profile is `ta` starts in Tamil; the round button changes it.
- `web/sw.js` opens the app without internet and shows the notifications. Chat and lists are never saved on the phone.
- **After changing anything in `web/`, run `npm run web:version`.** Phones open a saved copy of the app and fetch a new one, all files together, only when the version in `sw.js` changes. Deploying stops if you forget. A phone shows the new app the second time it is opened.
- Routes for the screens are in `src/api.ts`: `GET /api/me`, `/api/history`, `/api/lists`, `/api/reminders`, and `POST /api/lists/items`, `/api/lists/items/<id>` (`{"done": true}`), `/api/reminders/<id>/cancel`.

### Watch-outs

- Don't run `wrangler pages ...` here: in this folder it deploys the Worker, connected to the live database, under the name you give it.
- Run every npm and Wrangler command from `worker/`. The root folder has no `package.json`.
- `0001_init.sql` is already applied to the live database, so any table change goes in a new numbered migration.
- `DAILY_LIMIT` is set to 50, but the per-person counter isn't enforced until M7.
- If Wrangler errors about esbuild or workerd, run `npm install-scripts approve esbuild workerd`.
- Keys live only in Cloudflare secrets and your local `.dev.vars`, which is git-ignored. Never commit them: this repo is public.

## One-time setup (on your laptop, about 30 minutes)

You need Node.js 20 or later (developed on Node 24). No payment card anywhere.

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
   npm run user:add -- "Pavan" en --remote   # prints your token once; add --called=Amma if the others say "amma"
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
npm run dev                      # the app and the API on http://localhost:8787
npm test                         # 308 tests: router, auth, endpoints, config, IST time, prefilter, tools, agent, push, reminders, app
npm run typecheck
```

`wrangler dev` needs `wrangler login` for the Workers AI binding, because Workers AI always runs on Cloudflare.

## Feature branches and the test app

Each feature gets its own branch (`m3-reminder-delivery`, `m4-pwa`, `m5-voice-shortcuts`, `m6-document-qa`, `m7-hardening`). It is tested on a separate copy of the app, `family-agent-test`, which has its own database, and merged to `main` only when everything works. Then `main` is deployed to the live app.

```bash
cd worker
npm run db:migrate:test                    # only when the branch adds a migration
npm run deploy:test                        # https://family-agent-test.<you>.workers.dev
npm run user:add -- "Pavan" en --test      # a login for the test app
npm run user:add -- "Pavan" --new-token --test   # lost the token: a new one, the old one stops working
```

Its keys are set once with `npx wrangler secret put <NAME> --env test`. Both apps share the same free LLM limits.

## Settings you can change without code

In `worker/wrangler.jsonc` under `vars`:

- `GEMINI_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL`, `WORKERS_AI_MODEL`: swap a model when a free tier changes.
- `DAILY_LIMIT`: per-person chats a day (used from M7). Set to 50 to fit the free LLM quotas.
- `ALLOWED_ORIGIN`: other websites that may call the API. Empty: the app doesn't need it.
