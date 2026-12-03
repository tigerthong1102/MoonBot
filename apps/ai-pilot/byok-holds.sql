WITH pending AS (
  SELECT reserved, CASE
    WHEN provider IS NOT 'openrouter' THEN 'other_provider'
    WHEN EXISTS (SELECT 1 FROM mobile_turns t WHERE t.owner=u.owner AND t.id=u.id
                 AND t.state IN ('running','stopping')) THEN 'turn_in_progress'
    WHEN upstreamByok IS NOT NULL THEN 'upstream_flag'
    WHEN streamEvidence IS NOT NULL THEN 'stream_marker'
    WHEN coalesce(length(generation),0) NOT BETWEEN 1 AND 256 THEN 'missing_or_invalid_generation'
    WHEN EXISTS (SELECT 1 FROM mobile_byok_usage other
                 WHERE other.provider=u.provider AND other.generation=u.generation
                   AND (other.owner<>u.owner OR other.id<>u.id))
      OR EXISTS (SELECT 1 FROM requests r WHERE r.generation=u.generation)
      THEN 'generation_collision'
    WHEN reviewToken IS NOT NULL AND reviewUntil IS NULL THEN 'review_without_deadline'
    WHEN reviewToken IS NOT NULL AND unixepoch('now','subsec') IS NULL THEN 'clock_unavailable'
    WHEN reviewToken IS NOT NULL AND reviewUntil>unixepoch('now','subsec')*1000 THEN 'review_lease'
    WHEN coalesce(length(sessionProof),0)=0 THEN 'missing_session_proof'
    ELSE 'check_original_session'
  END AS first_observation
  FROM mobile_byok_usage u WHERE cost IS NULL
)
SELECT first_observation, count(*) AS holds, sum(reserved) AS reserved_micro_usd
FROM pending GROUP BY first_observation ORDER BY first_observation;
