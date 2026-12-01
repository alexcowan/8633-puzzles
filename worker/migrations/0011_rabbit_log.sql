-- Escaping the Rabbit Hole participation: who picked or checked what, and when. One row per action by a
-- student signed in by name (the class code + roster sign-in). What students type is not kept.
CREATE TABLE rabbit_log (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  at       TEXT NOT NULL,
  email    TEXT NOT NULL,
  team_id  TEXT NOT NULL,
  pick_id  TEXT,
  action   TEXT NOT NULL,   -- 'pick', 'open' or 'check'
  ok       INTEGER,         -- checks: items marked OK
  items    INTEGER          -- checks: items reviewed
);
CREATE INDEX rabbit_log_email ON rabbit_log (email, at);
