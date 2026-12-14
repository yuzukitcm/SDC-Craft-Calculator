CREATE TABLE IF NOT EXISTS teams (
  team_key TEXT PRIMARY KEY, team_name TEXT NOT NULL, salt TEXT NOT NULL, signature TEXT NOT NULL,
  inventory TEXT NOT NULL DEFAULT '[]', revision INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS deposits (
  team_key TEXT NOT NULL REFERENCES teams(team_key), id TEXT NOT NULL,
  material TEXT NOT NULL, quantity TEXT NOT NULL, base_revision INTEGER NOT NULL, next_inventory TEXT,
  PRIMARY KEY(team_key,id)
);

-- Apply the inventory and record the receipt in one SQLite write.
CREATE TRIGGER IF NOT EXISTS apply_deposit AFTER INSERT ON deposits
BEGIN
  UPDATE teams SET inventory=NEW.next_inventory,revision=revision+1
   WHERE team_key=NEW.team_key AND revision=NEW.base_revision;
  UPDATE deposits SET next_inventory=NULL WHERE team_key=NEW.team_key AND id=NEW.id;
END;
