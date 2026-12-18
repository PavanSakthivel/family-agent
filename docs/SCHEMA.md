# Family Agent: revised D1 schema (v2)

Dec 15, 2026 · approved by Pavan. Copied into the plan's "Database schema" section.

This extends the seven tables in the plan's "Database schema" section. It adds:

1. **Chat history** (`chat_messages`) so M2 follow-ups like "make it 7 instead" work.
2. **Daily request counts** (`usage_daily`) for the M7 per-user limit.
3. **Creator vs recipient on reminders** (`created_by`, `recipient_id`) for "remind amma to pay the EB bill".
4. **Repeating reminders** (`reminder_series`) for monthly bills and similar.

The rules from the plan still hold: every timestamp is unix seconds in UTC, shown in IST; every amount is integer paise.

Lines marked **[DECIDED]** were assumptions that Pavan approved on Dec 15, 2026.

Because nothing is built yet, this is written as a full replacement for `migrations/0001_init.sql`, not as a second migration. Once a real database exists, later changes go in `0002_...sql`.

## What changed, table by table

| Table | Change |
| --- | --- |
| `users` | Added `created_at`, `daily_limit` (optional per-person override) |
| `reminders` | `user_id` split into `created_by` + `recipient_id`; added `series_id`, `occurrence`, `created_at`, `sent_at`, `error` |
| `reminder_series` | **New.** One row per repeating reminder (e.g. "EB bill, every month on the 5th, 9 am") |
| `chat_messages` | **New.** Each user and assistant turn, per user |
| `usage_daily` | **New.** One counter row per user per day |
| `list_items`, `expenses`, `push_subscriptions`, `documents`, `doc_chunks` | Unchanged except an index on `expenses` and `created_at` where it was missing |

## Schema

```sql
-- migrations/0001_init.sql  (v2)
PRAGMA foreign_keys = ON;

CREATE TABLE users (
  id           INTEGER PRIMARY KEY,
  name         TEXT NOT NULL UNIQUE COLLATE NOCASE, -- display name the agent matches on: "Amma", "Pavan"
  token_hash   TEXT NOT NULL UNIQUE,      -- SHA-256 of the login token
  lang         TEXT NOT NULL DEFAULT 'en' CHECK (lang IN ('en','ta')),
  daily_limit  INTEGER,                   -- NULL = use the DAILY_LIMIT var (50). [DECIDED] per-person override is useful
  created_at   INTEGER NOT NULL           -- unix seconds, UTC
);
-- 0002_user_called.sql: ALTER TABLE users ADD COLUMN called TEXT;  what the others call them: "Amma,Mom"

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

-- migrations/0003_notes.sql
-- Facts to remember: "car key is in the drawer". Private to the person who said it, unless shared with the family.
CREATE TABLE notes (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES users(id),  -- who said it
  text        TEXT NOT NULL,
  shared      INTEGER NOT NULL DEFAULT 0 CHECK (shared IN (0, 1)),
  created_at  INTEGER NOT NULL,           -- unix seconds, UTC
  updated_at  INTEGER NOT NULL            -- when the fact was last changed ("now it's in the car")
);
CREATE INDEX idx_notes_user ON notes(user_id, updated_at);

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

## How each new piece is used

### Chat history

Read the last 10 turns before calling the LLM:

```sql
SELECT role, content FROM (
  SELECT id, role, content FROM chat_messages
  WHERE user_id = ?1 ORDER BY id DESC LIMIT 10
) ORDER BY id;
```

After each reply, insert the user turn, any tool turns, and the assistant turn in one `DB.batch()`.

- Tool turns store the saved row's id (e.g. `{"tool":"add_reminder","id":42,"due_at":...}`), so "make it 7 instead" can find reminder 42 without guessing.
- **Pruning [DECIDED]:** keep 30 days. The existing 1-minute cron deletes older rows once a day (e.g. when the IST time is 03:00): `DELETE FROM chat_messages WHERE created_at < ?1`. At a family's volume this stays far under D1's 500 MB even without pruning, but it keeps private chat from piling up.
- History is per user, not shared. **[DECIDED]** Amma doesn't see Pavan's chat.

### Daily request limit

Count and check in one statement at the start of `/api/chat`, before any LLM call:

```sql
INSERT INTO usage_daily (user_id, day, requests) VALUES (?1, ?2, 1)
ON CONFLICT (user_id, day) DO UPDATE SET requests = requests + 1
RETURNING requests;
```

If `requests` is over `COALESCE(users.daily_limit, env.DAILY_LIMIT)`, return the friendly "you've hit today's limit" reply without calling an LLM. `?2` is today's IST date from `util/time.ts`.

- Counting every request (not only LLM calls) is what stops a stuck Shortcut loop, which is the M7 goal. `llm_calls` is extra, so you can see how much quota the prefilter saves.
- Old rows are tiny (one per person per day); the same daily cleanup can drop rows older than 90 days. **[DECIDED]**

### Creator and recipient

- "Remind me to call the plumber" → `created_by = recipient_id = me`.
- "Remind amma to pay the EB bill Friday 6 pm" → `created_by = me`, `recipient_id = amma`. The agent resolves "amma" against `users.name`; if no name matches, it asks instead of guessing.
- The cron pushes to `recipient_id`'s subscriptions. The push text can say who set it: "Pavan: pay the EB bill".
- **[DECIDED]** One recipient per reminder. "Remind everyone" creates one reminder (or series) per family member.
- **[DECIDED]** Anyone in the family can set a reminder for anyone else, and both the creator and the recipient can cancel it.
- **[DECIDED]** The creator gets no extra push when it fires. The Reminders tab shows the creator each reminder they set for someone else, with its status (`pending`, `sent`, `failed`), so they can check it went out.

### Repeating reminders

Creating "remind me to pay the EB bill on the 5th of every month at 9 am" makes one `reminder_series` row and its first `reminders` row (`occurrence = 0`).

Occurrence *n* is due at `first_due_at` plus *n* × `repeat_every` `repeat_unit`, worked out **in IST** in `util/time.ts` and converted back to UTC. Always counting from `first_due_at` (not from the previous occurrence) means a reminder on the 31st goes 31 Jan → 28 Feb → 31 Mar, instead of drifting to the 28th forever. When a month is too short, it falls on that month's last day. IST has no daylight saving, so the 9 am stays 9 am.

The next occurrence is created **in the same batch as the claim**, so it exists even if the Worker dies mid-push. D1 runs a batch as one transaction:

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

- If the claim matched nothing (another cron run got it first), the INSERT also matches nothing. `UNIQUE(series_id, occurrence)` blocks a duplicate in any other case.
- One-off reminders (no `series_id`) skip the second statement.
- **Stopping a series:** `UPDATE reminder_series SET active = 0` and set its `pending` row to `cancelled`.
- **Editing a series** ("make the EB bill reminder 8 am"): update `reminder_series` and the `pending` row together. **[DECIDED]** Edits apply to future occurrences only.
- **If a send fails**, that occurrence is marked `failed`, but the next one is already scheduled, so one bad push doesn't end a monthly bill reminder.
- **[DECIDED]** Only fixed intervals (every N days, weeks, months or years). "Last Friday of the month" or "every weekday" aren't supported; the agent should say so instead of picking something close.

## Edge cases (settled)

- **Stuck `sending` rows.** If the Worker dies after claiming but before marking `sent`, the row would stay `sending` forever. Each cron run first marks any row stuck for over 10 minutes as `failed`. It never puts it back to `pending`, because that could send it twice. The next occurrence of a repeating reminder already exists, so the series carries on.

  ```sql
  UPDATE reminders SET status = 'failed', error = 'stuck in sending'
  WHERE status = 'sending' AND claimed_at < ?1;   -- ?1 = now - 600
  ```

- **Missed occurrences.** If the cron is down for a while, each overdue reminder is sent once, late. For a repeating reminder, the next occurrence is the first one still in the future: the code steps *n* forward from `occurrence + 1` until the due time is after now. This means a daily reminder after a 3-day outage sends one late push, not three. `occurrence` can then jump (e.g. 4 to 7), which `UNIQUE(series_id, occurrence)` allows.
- **Time zone.** Everyone is on IST for the MVP. A `users.tz` column is a later change, only if someone lives abroad.
- **Daily cleanup.** Once a day, the minute cron run at 03:00 IST deletes `chat_messages` older than 30 days and `usage_daily` rows older than 90 days.
