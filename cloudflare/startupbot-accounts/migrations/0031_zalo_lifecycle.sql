CREATE TABLE IF NOT EXISTS sb_zalo_accounts (
  owner TEXT PRIMARY KEY,
  retired INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS sb_zalo_retired ON sb_zalo_accounts(retired, owner);
CREATE TRIGGER IF NOT EXISTS sb_zalo_on_delete AFTER DELETE ON "user"
BEGIN
  INSERT INTO sb_zalo_accounts(owner,retired) VALUES(OLD.id,1)
      ON CONFLICT(owner) DO UPDATE SET retired=1;
END;
