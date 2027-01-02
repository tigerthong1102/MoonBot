-- Only an authenticated issuer browser session can create a handoff.
-- Never store a raw ticket, verifier or account bearer here.
CREATE TABLE sb_referral_handoff (
  fingerprint TEXT PRIMARY KEY NOT NULL,
  challenge TEXT NOT NULL,
  sessionId TEXT NOT NULL REFERENCES session(id) ON DELETE CASCADE,
  expires INTEGER NOT NULL
);
CREATE INDEX sb_referral_handoff_session ON sb_referral_handoff(sessionId);
CREATE INDEX sb_referral_handoff_expiry ON sb_referral_handoff(expires);
