-- Built-in choices only. No photo, path, device identifier or usage history.
CREATE TABLE IF NOT EXISTS account_appearance (
  owner TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  home TEXT NOT NULL DEFAULT '',
  mascot TEXT NOT NULL DEFAULT '',
  home_revision TEXT NOT NULL DEFAULT '',
  mascot_revision TEXT NOT NULL DEFAULT ''
);
