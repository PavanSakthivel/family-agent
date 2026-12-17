# Family AI Agent MVP plan

Dec 15, 2026 · @Pavan

## Goal and MVP scope

The MVP is a family assistant that runs entirely on free cloud tiers, so no PC has to stay on. Family members chat with it from an installable web app (PWA) or by voice through a phone shortcut, and it sends reminders as push notifications.

**In the MVP**

- Chat in Tamil or English, answered by free LLM APIs with automatic failover
- Reminders: create by chat ("remind amma to pay the EB bill Friday 6 pm"), delivered as push notifications
- Shared lists: groceries and chores, add or tick items by chat or tap
- Expenses: log by chat ("spent 450 on vegetables"), monthly total per category
- Family document Q&A over text and text-based PDFs you choose to upload
- One login token per family member
- Voice capture through Apple Shortcuts (iPhone) and HTTP Shortcuts (Android)

**Not in the MVP** (later phases)

- Android APK (Capacitor wrapper), Telegram bot, Google Calendar sync
- Voice replies inside the app, image or scanned-document reading
- Proactive morning briefs and habit learning
- Uploading sensitive documents (IDs, medical, bank papers)

## Architecture and $0 stack

One Cloudflare Worker is the whole backend: it answers the phones, calls the free LLMs, and wakes every minute to send due reminders.

*Diagram: Everything runs on free cloud tiers, so your PC can stay off (architecture · 2 clients, 1 Worker, 4 free services)*

Phones only ever talk to the Worker; the Worker talks to everything else, so API keys never reach a phone.

| Layer | Service | Free allowance |
| --- | --- | --- |
| Front end | Cloudflare Pages (PWA) | Static hosting on `*.pages.dev` |
| API, agent, cron | Cloudflare Workers | 100,000 requests a day, 10 ms CPU per request, 5 cron triggers |
| Data | D1 | 500 MB per database |
| Document search | Vectorize + Workers AI | 5M stored vector dimensions (about 4,800 chunks at 1,024 dims); 10,000 neurons a day |
| LLMs | Gemini, then Groq, then OpenRouter `:free`, then Workers AI | Daily request caps / free neurons per provider, which change often |
| Push | Browser push services | Free |
| Voice | Apple Shortcuts, HTTP Shortcuts app | Free |

Sources: [Workers limits](https://developers.cloudflare.com/workers/platform/limits), [D1 limits](https://developers.cloudflare.com/d1/platform/limits), [Cloudflare plans](https://www.cloudflare.com/plans).

## Project folder structure

One repo, two deployables: `worker/` (the API, crons and agent) and `web/` (the PWA). Create this layout on day one, even with empty files.

```
family-agent/
├── README.md
├── .gitignore                 # node_modules, .dev.vars, .wrangler/
├── docs/
│   ├── ARCHITECTURE.md
│   └── MVP_PLAN.md            # this plan
├── worker/
│   ├── wrangler.jsonc         # D1, Vectorize, AI bindings + cron trigger
│   ├── package.json
│   ├── tsconfig.json
│   ├── .dev.vars.example      # secret names only, never real keys
│   ├── migrations/
│   │   └── 0001_init.sql      # schema below
│   ├── src/
│   │   ├── index.ts           # fetch() routes + scheduled() cron entry
│   │   ├── auth.ts            # per-user token check
│   │   ├── llm/
│   │   │   ├── providers.ts   # Gemini, Groq, OpenRouter configs
│   │   │   └── router.ts      # failover on 429 / 5xx / timeout
│   │   ├── agent/
│   │   │   ├── prefilter.ts   # regex fast paths ("add milk", "list groceries")
│   │   │   ├── agent.ts       # LLM call with tool schemas, JSON output
│   │   │   ├── prompts.ts     # system prompt, Tamil/English rules
│   │   │   └── tools/
│   │   │       ├── reminders.ts
│   │   │       ├── lists.ts
│   │   │       ├── expenses.ts
│   │   │       └── docs.ts
│   │   ├── rag/
│   │   │   ├── chunk.ts
│   │   │   ├── embed.ts       # Workers AI bge-m3
│   │   │   └── search.ts      # Vectorize query + answer with sources
│   │   ├── push/
│   │   │   └── webpush.ts     # VAPID-signed web push
│   │   ├── cron/
│   │   │   └── reminders.ts   # sweep due reminders, claim, send, schedule next repeat
│   │   └── util/
│   │       └── time.ts        # IST <-> UTC
│   └── test/
│       ├── prefilter.test.ts
│       ├── router.test.ts
│       ├── reminders.test.ts
│       └── time.test.ts       # IST dates, month-end repeats
├── web/                       # PWA, deployed to Cloudflare Pages
│   ├── index.html
│   ├── app.js
│   ├── styles.css
│   ├── manifest.webmanifest
│   ├── sw.js                  # service worker: offline shell + push
│   ├── pdf.js                 # PDF text extraction in the browser
│   └── icons/
└── shortcuts/
    └── README.md              # how to build the Siri / HTTP Shortcuts
```

PDF text is pulled out in the browser, not in the Worker, because the free Worker plan allows only 10 ms of CPU per request.

## Database schema

Ten D1 (SQLite) tables cover the MVP. Times are stored in UTC and shown in IST; money is stored in paise so totals never hit floating-point errors. The full reasoning, with example queries, is in `docs/SCHEMA.md` in the project files.

- **Reminders** have a creator and a recipient, so "remind amma to pay the EB bill" pushes to Amma. Anyone in the family can set one for anyone, one recipient per reminder ("remind everyone" makes one each), and both people can cancel it.
- **Repeating reminders** live in `reminder_series` (every N days, weeks, months or years). Each delivery is a row in `reminders`, and a series has exactly one `pending` row at a time. Dates are counted from the first one in IST, so a 31st-of-the-month reminder lands on the last day of short months and returns to the 31st.
- **Chat history** is private to each person; the agent reads the last 10 turns and rows older than 30 days are deleted.
- **Daily limit** counts every `/api/chat` call per person per IST day (default 50, `users.daily_limit` overrides it).

```sql
-- migrations/0001_init.sql
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE, -- display name the agent matches on: "Amma", "Pavan"
  token_hash   TEXT NOT NULL UNIQUE,      -- SHA-256 of the login token
  lang         TEXT NOT NULL DEFAULT 'en' CHECK (lang IN ('en','ta')),
  daily_limit  INTEGER,                   -- NULL = use the DAILY_LIMIT var (50). [DECIDED] per-person override is useful
  created_at   INTEGER NOT NULL           -- unix seconds, UTC
);

-- ---------------------------------------------------------------
-- Reminders
-- ---------------------------------------------------------------

-- A repeating reminder. The cron never reads this table on its own;
-- it is only read when an occurrence is claimed, to create the next one.
CREATE TABLE reminder_series (
  id            INTEGER PRIMARY KEY,
  created_by    INTEGER NOT NULL REFERENCES users(id),
  recipient_id  INTEGER NOT NULL REFERENCES users(id),
  text          TEXT NOT NULL,
  first_due_at  INTEGER NOT NULL,         -- unix seconds, UTC: the anchor for every later occurrence
  repeat_unit   TEXT NOT NULL CHECK (repeat_unit IN ('day','week','month','year')),
  repeat_every  INTEGER NOT NULL DEFAULT 1 CHECK (repeat_every >= 1),  -- every N units
  until_at      INTEGER,                  -- NULL = forever; last allowed due_at, UTC
  active        INTEGER NOT NULL DEFAULT 1, -- 0 = stopped ("stop the EB bill reminder")
  created_at    INTEGER NOT NULL
);

-- One row per delivery. A one-off reminder has series_id NULL.
-- A repeating reminder has exactly one 'pending' row at a time: the next one.
CREATE TABLE reminders (
  id            INTEGER PRIMARY KEY,
  created_by    INTEGER NOT NULL REFERENCES users(id),  -- who asked ("Pavan")
  recipient_id  INTEGER NOT NULL REFERENCES users(id),  -- who gets the push ("Amma")
  text          TEXT NOT NULL,
  due_at        INTEGER NOT NULL,         -- unix seconds, UTC
  status        TEXT NOT NULL DEFAULT 'pending'
                CHECK (status IN ('pending','sending','sent','failed','cancelled')),
  claimed_at    INTEGER,
  sent_at       INTEGER,
  error         TEXT,                     -- last push error, for wrangler tail / debugging
  series_id     INTEGER REFERENCES reminder_series(id),
  occurrence    INTEGER NOT NULL DEFAULT 0, -- 0 for the first, 1 for the next, ...
  created_at    INTEGER NOT NULL,
  UNIQUE (series_id, occurrence)          -- a series can never get the same occurrence twice
);
CREATE INDEX idx_reminders_due       ON reminders(status, due_at);
CREATE INDEX idx_reminders_recipient ON reminders(recipient_id, status, due_at); -- "what are my reminders?"
CREATE INDEX idx_reminders_creator   ON reminders(created_by, status, due_at);   -- "what did I ask you to remind amma?"
CREATE UNIQUE INDEX idx_reminders_series_pending ON reminders(series_id) WHERE status = 'pending' AND series_id IS NOT NULL;

-- ---------------------------------------------------------------
-- Chat history (M2)
-- ---------------------------------------------------------------
CREATE TABLE chat_messages (
  id          INTEGER PRIMARY KEY,        -- increasing, so ORDER BY id = time order
  user_id     INTEGER NOT NULL REFERENCES users(id),
  role        TEXT NOT NULL CHECK (role IN ('user','assistant','tool')),
  content     TEXT NOT NULL,              -- the text; for 'tool', compact JSON of the call and result
  provider    TEXT,                       -- 'gemini' | 'groq' | 'openrouter' | 'workers-ai' | 'prefilter'; NULL for user turns
  source      TEXT,                       -- 'pwa' | 'voice'. [DECIDED] useful for debugging Shortcuts
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_chat_user ON chat_messages(user_id, id);

-- ---------------------------------------------------------------
-- Daily request limit (M7)
-- ---------------------------------------------------------------
CREATE TABLE usage_daily (
  user_id     INTEGER NOT NULL REFERENCES users(id),
  day         TEXT NOT NULL,              -- 'YYYY-MM-DD' in IST. [DECIDED] the limit resets at IST midnight
  requests    INTEGER NOT NULL DEFAULT 0, -- every /api/chat call
  llm_calls   INTEGER NOT NULL DEFAULT 0, -- calls that reached an LLM (prefilter hits don't count)
  PRIMARY KEY (user_id, day)
) WITHOUT ROWID;

-- ---------------------------------------------------------------
-- Unchanged from the plan (plus created_at / indexes)
-- ---------------------------------------------------------------
CREATE TABLE list_items (
  id          INTEGER PRIMARY KEY,
  list        TEXT NOT NULL,              -- 'groceries' | 'chores'
  text        TEXT NOT NULL,
  done        INTEGER NOT NULL DEFAULT 0,
  added_by    INTEGER REFERENCES users(id),
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_list_items ON list_items(list, done);

CREATE TABLE expenses (
  id           INTEGER PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id),
  amount_paise INTEGER NOT NULL CHECK (amount_paise > 0),
  category     TEXT NOT NULL,
  note         TEXT,
  spent_at     INTEGER NOT NULL           -- unix seconds, UTC
);
CREATE INDEX idx_expenses_spent ON expenses(spent_at, category);

CREATE TABLE push_subscriptions (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),
  endpoint    TEXT NOT NULL UNIQUE,
  p256dh      TEXT NOT NULL,
  auth        TEXT NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX idx_push_user ON push_subscriptions(user_id);

CREATE TABLE documents (
  id          INTEGER PRIMARY KEY,
  title       TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES users(id),
  created_at  INTEGER NOT NULL
);

CREATE TABLE doc_chunks (
  id          TEXT PRIMARY KEY,           -- same id as the Vectorize vector
  document_id INTEGER NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL,
  text        TEXT NOT NULL
);
```

The reminder sweep claims each row and creates the next occurrence of a repeating reminder in one D1 batch (a single transaction), so overlapping cron runs can never send it twice and a crash mid-push can't end a series:

```ts
// nextOccurrence & nextDue computed in JS from the series row (first future occurrence > now)
await env.DB.batch([
  env.DB.prepare(`UPDATE reminders SET status='sending', claimed_at=?1
                  WHERE id=?2 AND status='pending'
                  RETURNING id, recipient_id, created_by, text, series_id, occurrence`).bind(now, id),
  env.DB.prepare(`INSERT OR IGNORE INTO reminders
                    (created_by, recipient_id, text, due_at, series_id, occurrence, created_at)
                  SELECT s.created_by, s.recipient_id, s.text, ?3, s.id, ?4, ?1
                  FROM reminders r JOIN reminder_series s ON s.id = r.series_id
                  WHERE r.id = ?2 AND r.status = 'sending' AND r.claimed_at = ?1
                    AND s.active = 1 AND (s.until_at IS NULL OR ?3 <= s.until_at)`).bind(now, id, nextDue, nextOccurrence),
]);
```

The daily limit is checked with one atomic statement before any LLM call:

```sql
INSERT INTO usage_daily (user_id, day, requests) VALUES (?1, ?2, 1)
ON CONFLICT (user_id, day) DO UPDATE SET requests = requests + 1
RETURNING requests;
```

## Milestones

Eight milestones take the MVP from an empty folder to the family using it, roughly 5 to 6 weeks part-time. Each ends with something you can test on your phone; don't start the next one until its done check passes.

### M0: Accounts and skeleton (day 1)

- [ ] Create a free Cloudflare account; get Gemini, Groq and OpenRouter API keys (no billing on any)
- [ ] Create the folder structure above and push it to a private GitHub repo
- [ ] `npm create cloudflare` inside `worker/`, choose the TypeScript Worker template
- [ ] Add `GET /health` returning `ok`, then `wrangler deploy`

Done when: `https://<name>.workers.dev/health` answers `ok` from your phone with your PC off.

### M1: Auth and the LLM router (week 1)

- [ ] `auth.ts`: read `Authorization: Bearer <token>`, hash it, look it up in `users`
- [ ] A small script to create a user and print their token once
- [ ] `llm/router.ts`: try Gemini, then Groq, then OpenRouter; move on after a 429, a 5xx or 15 seconds
- [ ] `POST /api/chat` returns the model's reply plus which provider answered
- [ ] Tests for the router with fake providers that fail on purpose

Done when: chat works with a valid token, a wrong token gets 401, and turning off one key still gets an answer.

### M2: Agent and tools (week 2)

- [ ] `prefilter.ts`: regex fast paths for simple commands, which skip the LLM
- [ ] `agent.ts`: send the message with tool schemas, ask for JSON tool calls, run them, reply
- [ ] Tools: `add_reminder`, `list_reminders`, `add_item`, `tick_item`, `show_list`, `add_expense`, `expense_summary`
- [ ] System prompt: reply in the user's language, convert spoken times to IST, confirm what was saved
- [ ] Save every turn in `chat_messages` and send the last 10 with each request, so follow-ups ("make it 7 instead") work; tool turns store the saved row's id
- [ ] Reminders: resolve names ("amma") against `users.name` and ask if none match; `add_reminder` takes an optional repeat (every N days, weeks, months or years) and creates a `reminder_series`; add `cancel_reminder`

Done when: "remind me to call the plumber tomorrow 10am", "add milk and eggs" and "spent 450 on vegetables" each create the right row, in English and in Tamil.

### M3: Reminder delivery (week 3)

- [ ] Generate VAPID keys; store the private key as a Worker secret
- [ ] `POST /api/push/subscribe` saves a browser's push subscription
- [ ] Cron `* * * * *` runs `cron/reminders.ts`: mark rows stuck in `sending` over 10 minutes as `failed`, select due `pending` rows, claim each and create the next repeat in one batch, push to the recipient, mark `sent`
- [ ] Overdue reminders send once, late; the next repeat skips to the first future time
- [ ] Once a day at 03:00 IST, delete chat older than 30 days and usage rows older than 90 days
- [ ] Remove subscriptions that the push service reports as expired (404 or 410)

Done when: a reminder set for 2 minutes ahead arrives on a locked phone, exactly once; one set for another family member arrives on their phone; and a daily repeat set 2 minutes ahead fires today and is scheduled for tomorrow.

### M4: PWA (weeks 3 to 4)

- [ ] Chat screen, plus Lists and Reminders tabs that read the API directly
- [ ] `manifest.webmanifest` + icons so it installs to the home screen
- [ ] `sw.js`: cache the app shell and show push notifications
- [ ] First-run screen: paste your token, allow notifications
- [ ] Deploy `web/` to Cloudflare Pages

Done when: it installs on an Android phone and an iPhone (from Safari, iOS 16.4 or later), and reminders arrive on both.

### M5: Voice shortcuts (week 4)

- [ ] iPhone: Shortcut with Dictate Text → Get Contents of URL (POST `/api/chat`, token header) → Speak Text
- [ ] Android: the same request in the HTTP Shortcuts app, as a home-screen button
- [ ] Write both setups in `shortcuts/README.md`

Done when: "Hey Siri, Ask Blu, add rice to groceries" adds the item.

### M6: Family document Q&A (week 5)

- [ ] Upload screen in the PWA: extract PDF or text in the browser with pdf.js, send plain text only
- [ ] Worker splits text into about 800-character chunks with overlap, embeds with `@cf/baai/bge-m3`, stores vectors in Vectorize and text in `doc_chunks`
- [ ] `search_docs` tool: top 5 chunks go to the LLM, which must name the document it used
- [ ] Delete a document and all its vectors

Done when: after uploading the house rental agreement, "when does our rent agreement end?" answers correctly and names the file.

### M7: Hardening and family rollout (week 6)

- [ ] Friendly replies when every provider is rate-limited or D1 hits its daily limit
- [ ] Per-user request limit (`usage_daily`, default 50 a day, reset at IST midnight), so a stuck loop can't use up the free quota
- [ ] Log errors with `wrangler tail`; fix the top issues
- [ ] Create a token for each family member; install the app on their phones

Done when: every family member has used it for a week without you fixing anything by hand.

## Setup commands and secrets

Everything below runs from your laptop once; after `deploy`, the laptop can be off.

```bash
# one-time
npm create cloudflare@latest worker      # TypeScript Worker template
cd worker
npx wrangler login
npx wrangler d1 create family-agent-db   # copy the database_id it prints
npx wrangler vectorize create family-docs --dimensions=1024 --metric=cosine   # bge-m3 = 1024 dims
npx web-push generate-vapid-keys         # public key -> vars, private key -> secret

# secrets (prompted, never written to files)
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put GROQ_API_KEY
npx wrangler secret put OPENROUTER_API_KEY
npx wrangler secret put VAPID_PRIVATE_KEY

# database
npx wrangler d1 migrations apply family-agent-db --local
npx wrangler d1 migrations apply family-agent-db --remote

# daily loop
npx wrangler dev                          # local testing
npx wrangler deploy                       # ship the Worker
npx wrangler pages deploy ../web --project-name family-agent   # ship the PWA
npx wrangler tail                         # live logs
```

```jsonc
// worker/wrangler.jsonc
{
  "name": "family-agent",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01",
  "d1_databases": [{ "binding": "DB", "database_name": "family-agent-db", "database_id": "<from d1 create>" }],
  "vectorize": [{ "binding": "VEC", "index_name": "family-docs" }],
  "ai": { "binding": "AI" },
  "triggers": { "crons": ["* * * * *"] },
  "vars": {
    "VAPID_PUBLIC_KEY": "<public key>",
    "VAPID_SUBJECT": "mailto:<your email>",
    "ALLOWED_ORIGIN": "https://family-agent.pages.dev"
  }
}
```

| Secret | Where it comes from | Used by |
| --- | --- | --- |
| `GEMINI_API_KEY` | Google AI Studio, no billing project | LLM router, first choice |
| `GROQ_API_KEY` | GroqCloud console | LLM router, second choice |
| `OPENROUTER_API_KEY` | OpenRouter, `:free` models only | LLM router, third choice |
| `VAPID_PRIVATE_KEY` | `web-push generate-vapid-keys` | Signing push notifications |

The Worker should answer CORS requests only from `ALLOWED_ORIGIN`, and `.dev.vars` (local secrets) stays in `.gitignore`.

## Staying at $0, risks and after the MVP

The project stays free as long as no payment card or billing is attached anywhere; over a limit, services return errors until the daily reset instead of charging.

**Rules that keep it at $0**

- No card on Cloudflare, and no billing on the Google project behind the Gemini key (billing moves Gemini to the paid tier)
- Only `:free` model ids on OpenRouter
- Free `*.workers.dev` and `*.pages.dev` addresses, no custom domain
- Android app later by sideloading an APK, not the Play Store; iPhone uses the PWA and Shortcuts, not a native app

| Risk | What happens | Fallback |
| --- | --- | --- |
| A provider cuts or changes its free tier | That provider returns errors | The router skips it; swap in another free provider in `providers.ts` |
| Daily rate limits hit | Replies fail for the rest of the day | Regex fast paths skip the LLM; per-user daily cap; "try again later" reply |
| Gemini free tier may use prompts for training | Family text could leave your control | Don't upload sensitive documents; keep IDs, medical and bank papers out |
| Worker URL is public | Anyone could call the API | Token check on every route; CORS locked to your Pages origin |
| 10 ms CPU limit on the free Worker plan | Heavy work fails | PDF parsing happens in the browser; the Worker only waits on APIs |
| Cron runs in UTC | Reminders fire 5.5 hours off | Store UTC, convert from IST in `util/time.ts`, test it |
| iPhone push needs the app on the home screen | iPhone users get no reminders | First-run screen tells them to install from Safari first |

**After the MVP**, in rough order: an Android APK via Capacitor, morning briefs from a second cron, Google Calendar sync, voice replies in the app, and a Telegram bot as another front end on the same API.
