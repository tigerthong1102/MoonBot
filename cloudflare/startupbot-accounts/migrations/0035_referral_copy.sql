CREATE TABLE IF NOT EXISTS sb_referral_copy (
  locale TEXT NOT NULL,
  field TEXT NOT NULL,
  revision INTEGER NOT NULL CHECK (revision > 0),
  value TEXT,
  previous TEXT,
  changed INTEGER NOT NULL,
  editor TEXT NOT NULL,
  PRIMARY KEY (locale, field)
);
