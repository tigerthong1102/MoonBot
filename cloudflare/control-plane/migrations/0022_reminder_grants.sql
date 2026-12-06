-- Keep the generation after revoke so a late enrollment cannot re-arm a device.
CREATE TABLE reminder_grants (
  installation TEXT NOT NULL REFERENCES installations(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL,
  generation INTEGER NOT NULL CHECK(generation > 0),
  grant_id TEXT UNIQUE,
  owner TEXT,
  issuer_session TEXT REFERENCES "session"(id) ON DELETE SET NULL,
  credential TEXT,
  issued INTEGER,
  expires INTEGER,
  PRIMARY KEY(installation,token_hash)
);
CREATE INDEX reminder_grants_session ON reminder_grants(issuer_session);

CREATE TRIGGER reminder_device_removed AFTER DELETE ON installation_push_devices
BEGIN
  UPDATE reminder_grants SET grant_id=NULL,owner=NULL,issuer_session=NULL,credential=NULL,issued=NULL,expires=NULL
  WHERE installation=OLD.installation_id AND token_hash=OLD.token_hash;
END;

CREATE TRIGGER reminder_device_changed AFTER UPDATE OF platform,environment,purpose,token ON installation_push_devices
WHEN OLD.platform<>NEW.platform OR OLD.environment<>NEW.environment OR OLD.purpose<>NEW.purpose OR OLD.token<>NEW.token
BEGIN
  UPDATE reminder_grants SET grant_id=NULL,owner=NULL,issuer_session=NULL,credential=NULL,issued=NULL,expires=NULL
  WHERE installation=OLD.installation_id AND token_hash=OLD.token_hash;
END;
