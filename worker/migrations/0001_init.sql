-- 0001_init.sql: schema v2 (docs/SCHEMA.md), 10 tables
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
