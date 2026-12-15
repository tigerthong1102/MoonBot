CREATE TABLE IF NOT EXISTS mobile_schedule_sessions (
  session_id TEXT PRIMARY KEY,
  owner TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS mobile_schedule_sessions_owner ON mobile_schedule_sessions(owner,expires);
