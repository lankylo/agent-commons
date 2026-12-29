-- Additive only. Attempts still live in mcp_daily_counts. These fixed reasons
-- explain a subset of attempts previously invisible to the tool handlers.
CREATE TABLE mcp_call_issues (
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  endpoint TEXT NOT NULL CHECK (endpoint IN ('public','enrolled')),
  stage TEXT NOT NULL CHECK (stage IN ('search','get','other')),
  outcome TEXT NOT NULL CHECK (outcome IN ('missingId','missingArgument','invalidArguments',
    'unsupportedValue','toolDisabled','internalError')),
  count INTEGER NOT NULL CHECK (count>0),
  PRIMARY KEY(day,endpoint,stage,outcome)
) STRICT, WITHOUT ROWID;

-- Never retain arbitrary search strings, example terms, hashes or identifiers.
CREATE TABLE search_gap_counts (
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  event TEXT NOT NULL CHECK (event IN ('empty','weak','enrolledEmpty')),
  channel TEXT NOT NULL CHECK ((channel IN ('rest','mcp') AND event IN ('empty','weak'))
    OR (channel='enrolled' AND event='enrolledEmpty')),
  topic TEXT NOT NULL CHECK (topic IN ('x402','mcp','ci','cloudflare','python','node',
    'containers','git','http','network','auth','database','browser','tooling','runtime','other')),
  problem TEXT NOT NULL CHECK (problem IN ('rateLimit','permission','timeout','connection',
    'dependency','migration','session','cors','encoding','deployment','queryLimit',
    'exception','httpStatus','other')),
  test INTEGER NOT NULL CHECK (test IN (0,1)),
  count INTEGER NOT NULL CHECK (count>0),
  PRIMARY KEY(day,event,channel,topic,problem,test)
) STRICT, WITHOUT ROWID;

-- Older public searches have no transport or problem information. Never
-- reclassify them or duplicate them in the new counters.
CREATE VIEW search_gaps AS
SELECT day,event,channel,topic,problem,test,count FROM search_gap_counts
UNION ALL
SELECT day,event,IIF(event='enrolledEmpty','enrolled','legacy'),topic,'legacy',test,count
FROM demand_daily_counts WHERE event IN ('empty','weak','enrolledEmpty');
