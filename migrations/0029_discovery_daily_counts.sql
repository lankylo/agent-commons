-- Aggregate events only. Record keys are populated exclusively from public search results.
CREATE TABLE discovery_daily_counts (
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  event TEXT NOT NULL CHECK (event IN (
    'restSearch', 'mcpSearch', 'zeroResults', 'match', 'sampleQuote', 'recordQuote',
    'publicInit', 'enrolledInit', 'enrolledTool', 'publicGet', 'searchCrawler', 'searchReferral'
  )),
  record_id TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 0,
  count INTEGER NOT NULL CHECK (count > 0),
  CHECK ((event = 'match' AND record_id <> '' AND version > 0)
      OR (event <> 'match' AND record_id = '' AND version = 0)),
  PRIMARY KEY (day, event, record_id, version)
) STRICT, WITHOUT ROWID;
