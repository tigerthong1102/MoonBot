CREATE TABLE IF NOT EXISTS sb_zalo_accounts (
  owner TEXT PRIMARY KEY,
  retired INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sb_zalo_retired ON sb_zalo_accounts(retired, owner);
CREATE TRIGGER IF NOT EXISTS sb_zalo_on_delete AFTER DELETE ON "user"
BEGIN
  UPDATE sb_zalo_accounts SET retired=1 WHERE owner=OLD.id;
END;
