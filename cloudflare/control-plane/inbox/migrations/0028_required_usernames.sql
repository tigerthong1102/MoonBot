DROP TRIGGER IF EXISTS inbox_twin_username_on_account;
DROP TRIGGER IF EXISTS inbox_twin_username_named_insert;
DROP TRIGGER IF EXISTS inbox_twin_username_named_update;

CREATE TABLE IF NOT EXISTS inbox_twin_legacy_usernames (
  owner TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  handle TEXT NOT NULL
);
CREATE TABLE inbox_unselected_username_cleanup (
  owner TEXT PRIMARY KEY,
  handle TEXT NOT NULL
);
INSERT INTO inbox_unselected_username_cleanup(owner,handle)
  SELECT h.owner,h.handle FROM inbox_twin_handles h
  WHERE h.automatic=1 OR (
    substr(h.handle,1,2)='u-' AND length(h.handle) IN (18,30)
    AND substr(h.handle,3) NOT GLOB '*[^0-9a-f]*'
    AND NOT EXISTS(SELECT 1 FROM inbox_twin_legacy_usernames x WHERE x.owner=h.owner AND x.handle=h.handle)
  );

CREATE TABLE inbox_retired_twin_usernames (
  handle TEXT COLLATE NOCASE PRIMARY KEY
);
INSERT INTO inbox_retired_twin_usernames SELECT handle FROM inbox_unselected_username_cleanup;
DELETE FROM inbox_twin_handles WHERE owner IN (SELECT owner FROM inbox_unselected_username_cleanup);
DELETE FROM inbox_group_twins WHERE owner NOT IN (SELECT owner FROM inbox_twin_handles);
DELETE FROM inbox_twin_pairings WHERE owner NOT IN (SELECT owner FROM inbox_twin_handles);
DROP TABLE inbox_unselected_username_cleanup;
DROP TABLE inbox_twin_legacy_usernames;
