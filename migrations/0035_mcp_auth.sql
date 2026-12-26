-- Preserve the original total. Before this rollout neither subtype was measured.
-- These zero defaults also support writes by the previous Worker during deployment.
ALTER TABLE mcp_daily_counts ADD COLUMN auth_missing INTEGER NOT NULL DEFAULT 0
  CHECK (auth_missing >= 0 AND (auth_missing = 0 OR
    (endpoint = 'enrolled' AND stage = 'transport' AND outcome = 'auth')));
ALTER TABLE mcp_daily_counts ADD COLUMN auth_rejected INTEGER NOT NULL DEFAULT 0
  CHECK (auth_rejected >= 0 AND auth_missing + auth_rejected <= count AND
    (auth_rejected = 0 OR (endpoint = 'enrolled' AND stage = 'transport' AND outcome = 'auth')));
