CREATE TABLE inbox_spam_reports (
  reporter TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  sender TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created INTEGER NOT NULL,
  unsolicited INTEGER NOT NULL CHECK (unsolicited IN (0, 1)),
  PRIMARY KEY (reporter, sender),
  CHECK (reporter <> sender)
);
CREATE INDEX inbox_spam_reports_recent ON inbox_spam_reports(sender, unsolicited, created);
CREATE INDEX inbox_spam_reports_expiry ON inbox_spam_reports(created);
