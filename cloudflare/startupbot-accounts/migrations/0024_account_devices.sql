CREATE TABLE sb_device (
  code TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  email TEXT NOT NULL,
  expires INTEGER NOT NULL,
  approvedBy TEXT REFERENCES user(id) ON DELETE CASCADE,
  completedSession TEXT REFERENCES session(id) ON DELETE CASCADE,
  approvedSession TEXT REFERENCES session(id) ON DELETE CASCADE
);
CREATE INDEX sb_device_expires ON sb_device(expires);
CREATE INDEX sb_device_approver ON sb_device(approvedSession);
CREATE TABLE sb_device_session (
  sessionId TEXT PRIMARY KEY REFERENCES session(id) ON DELETE CASCADE
);
CREATE TABLE sb_passkey (
  id TEXT PRIMARY KEY,
  userId TEXT NOT NULL REFERENCES user(id) ON DELETE CASCADE,
  publicKey BLOB NOT NULL,
  counter INTEGER NOT NULL,
  createdAt INTEGER NOT NULL
);
CREATE INDEX sb_passkey_owner ON sb_passkey(userId);
CREATE TABLE sb_ceremony (
  nonce TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  sessionId TEXT REFERENCES session(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX sb_ceremony_expires ON sb_ceremony(expires);
