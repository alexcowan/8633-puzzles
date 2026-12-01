-- Skipping the Rabbit Hole sign-in: a student gives the class code and picks their name, and gets a key
-- that opens only this game for their team (never the team's audit). Stored only as a hash.
CREATE TABLE rabbit_sessions (
  token_hash TEXT PRIMARY KEY,
  team_id    TEXT NOT NULL,
  email      TEXT NOT NULL,
  at         TEXT NOT NULL
);
