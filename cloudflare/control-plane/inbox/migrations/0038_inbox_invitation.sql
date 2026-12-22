-- Claim an invitation once, even if a mail provider times out after delivery.
ALTER TABLE inbox_members ADD COLUMN invitation_claimed INTEGER NOT NULL DEFAULT 0 CHECK(invitation_claimed IN (0,1));
