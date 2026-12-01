-- Picks whose reading or zoom-out came back incomplete (the AI closed a nested part early). They can't be
-- repaired, so remove them, which also gives the team those picks back.
DELETE FROM rabbit_picks WHERE pick LIKE '%"given":""%' OR pick LIKE '%"mvc":""%' OR pick LIKE '%"steps":[]%';
