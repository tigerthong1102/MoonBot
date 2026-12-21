ALTER TABLE discovery_preferences ADD COLUMN measure_start INTEGER;
ALTER TABLE discovery_preferences ADD COLUMN market TEXT;
CREATE TABLE discovery_metrics (
  dimension TEXT NOT NULL, label TEXT NOT NULL, accounts INTEGER NOT NULL,
  successes INTEGER, updated_at INTEGER NOT NULL, PRIMARY KEY(dimension,label)
);
CREATE TABLE discovery_help (
  owner TEXT PRIMARY KEY REFERENCES discovery_preferences(owner) ON DELETE CASCADE,
  ticket TEXT UNIQUE NOT NULL, revision TEXT NOT NULL, expires INTEGER NOT NULL
);
CREATE TABLE discovery_access_log (
  receipt TEXT PRIMARY KEY, operator TEXT NOT NULL, reason TEXT NOT NULL, accessed INTEGER NOT NULL
);
CREATE TRIGGER reset_discovery_help AFTER UPDATE OF revision ON discovery_preferences
WHEN OLD.revision <> NEW.revision BEGIN
 DELETE FROM discovery_help WHERE owner=NEW.owner;
END;

CREATE VIEW discovery_rollup AS
WITH clock AS (SELECT CAST(unixepoch()/86400 AS INTEGER) AS today),
participants AS (
 SELECT owner, measured, market, measure_start, today FROM discovery_preferences,clock
 WHERE json_extract(settings,'$.measure')=1 AND json_extract(settings,'$.enabled')=1
),
flags AS (
 SELECT DISTINCT p.owner, p.market, x.key AS label FROM participants p, json_each(p.measured) x, json_each(x.value) d
 WHERE CAST(d.key AS INTEGER) BETWEEN p.today-29 AND p.today
),
observations AS (
 SELECT CASE WHEN label GLOB '$model.*' THEN 'models'
             WHEN label GLOB '$skill.*' THEN 'skills' ELSE 'markets' END AS dimension,
        CASE WHEN label GLOB '$*' THEN substr(label,8) ELSE market||' / '||label END AS label,
        owner, NULL AS success
 FROM flags
 WHERE label GLOB '$model.*' OR label GLOB '$skill.*' OR (market IS NOT NULL AND label NOT GLOB '$*')
 UNION ALL SELECT 'features',substr(a.label,8),a.owner,b.owner IS NOT NULL FROM flags a
 LEFT JOIN flags b ON a.owner=b.owner AND b.label='$done.'||substr(a.label,8) WHERE a.label GLOB '$start.*'
 UNION ALL SELECT 'guides',substr(a.label,8),a.owner,b.owner IS NOT NULL FROM flags a
 LEFT JOIN flags b ON a.owner=b.owner AND b.label='$adopt.'||substr(a.label,8) WHERE a.label GLOB '$guide.*'
 UNION ALL SELECT 'retention','D'||(p.today-1-p.measure_start),p.owner,
   EXISTS (SELECT 1 FROM json_each(p.measured,'$."$active"') WHERE cast(key AS INTEGER)=p.today-1)
 FROM participants p WHERE p.today-1-p.measure_start IN (7,30)
)
SELECT dimension,label,count(*) AS accounts,
  CASE WHEN sum(success)>=10 AND count(*)-sum(success)>=10 THEN sum(success) END AS successes
FROM observations GROUP BY dimension,label HAVING count(*)>=10;
