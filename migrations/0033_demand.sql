-- No query text, user identifiers, referrers or arbitrary category labels.
CREATE TABLE demand_daily_counts (
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  event TEXT NOT NULL,
  topic TEXT NOT NULL,
  record_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  test INTEGER NOT NULL CHECK (test IN (0,1)),
  count INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY(day,event,topic,record_id,version,test),
  CHECK (
    (event IN ('empty','weak','enrolledEmpty') AND record_id='' AND version=0
      AND topic IN ('x402','mcp','ci','cloudflare','python','node','containers','git','other'))
    OR (event IN ('html','markdown','json','quote') AND topic='' AND record_id<>'' AND version>0)
  )
) STRICT;

-- One indicator per existing recipient. Inherits report deletion and expiry.
ALTER TABLE needs_recipients ADD COLUMN surfaced_link TEXT;
