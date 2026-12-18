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
