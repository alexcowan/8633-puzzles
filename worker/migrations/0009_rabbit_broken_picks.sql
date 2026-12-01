-- Picks made before nested replies were read correctly came back without a reading or a zoom-out.
-- They can't be repaired, so remove them (which also gives the team those picks back).
DELETE FROM rabbit_picks WHERE pick LIKE '%"does":"undefined"%' OR pick NOT LIKE '%"story":"%';
