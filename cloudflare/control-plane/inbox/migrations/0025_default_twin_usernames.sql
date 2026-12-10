-- Retain the preview schema for upgrade compatibility. Fresh accounts choose
-- their usernames explicitly, without first creating any public placeholder.
ALTER TABLE inbox_twin_handles ADD COLUMN automatic INTEGER NOT NULL DEFAULT 0 CHECK(automatic IN (0,1));
CREATE TABLE inbox_twin_legacy_usernames (
  owner TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  handle TEXT NOT NULL
);
INSERT INTO inbox_twin_legacy_usernames SELECT owner,handle FROM inbox_twin_handles;
