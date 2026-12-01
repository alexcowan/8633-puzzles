-- Skipping the Rabbit Hole (Session 13): the functions picked from each team's repo for students to read.
-- One row per pick; the pick holds the lines, the AI's own reading and the zoom-out (JSON). Answers aren't kept.
CREATE TABLE rabbit_picks (
  id       TEXT PRIMARY KEY,
  team_id  TEXT NOT NULL,
  at       TEXT NOT NULL,
  pick     TEXT NOT NULL
);
CREATE INDEX rabbit_picks_team ON rabbit_picks (team_id, at);
