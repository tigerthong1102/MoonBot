CREATE TABLE reminder_push_attempts (
  event_hash TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
CREATE INDEX reminder_push_expiry ON reminder_push_attempts(expires_at);
