CREATE TABLE IF NOT EXISTS discovery_preferences (
  owner TEXT PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
  revision TEXT NOT NULL,
  sequence INTEGER NOT NULL DEFAULT 0,
  consent_day INTEGER NOT NULL,
  settings TEXT NOT NULL CHECK(json_valid(settings)),
  signals TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(signals)),
  measured TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(measured)),
  alert_after INTEGER,
  expires_day INTEGER
);
CREATE INDEX IF NOT EXISTS discovery_expiry ON discovery_preferences(expires_day) WHERE expires_day IS NOT NULL;

-- One contribution per topic and account in the rolling window. Never export
-- the source rows or offer filtering by account, day, locale or device.
CREATE VIEW IF NOT EXISTS discovery_trends AS
WITH per_account AS (
  SELECT p.owner, t.key AS topic,
    max((d.value & 1) != 0) AS opened,
    max((d.value & 2) != 0) AS used,
    count(*) > 1 AS returned
  FROM discovery_preferences p, json_each(p.measured) t, json_each(t.value) d
  WHERE json_extract(p.settings,'$.enabled') = 1 AND json_extract(p.settings,'$.measure') = 1
    AND cast(d.key AS INTEGER) BETWEEN cast(unixepoch()/86400 AS INTEGER)-29 AND cast(unixepoch()/86400 AS INTEGER)
  GROUP BY p.owner, t.key
)
SELECT topic,
  CASE WHEN sum(opened)>=10 THEN sum(opened) END AS opens,
  CASE WHEN sum(used)>=10 THEN sum(used) END AS visits,
  CASE WHEN sum(returned)>=10 THEN sum(returned) END AS repeat_days
FROM per_account
GROUP BY topic
HAVING sum(opened)>=10 OR sum(used)>=10 OR sum(returned)>=10;

-- The scheduled job replaces the previous briefing in one D1 transaction.
CREATE TABLE IF NOT EXISTS discovery_brief (
  topic TEXT PRIMARY KEY, opens INTEGER, visits INTEGER, repeat_days INTEGER,
  pitch TEXT NOT NULL, updated_at INTEGER NOT NULL
);
