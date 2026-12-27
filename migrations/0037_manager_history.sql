-- Private operational aggregates. One immutable observation per completed UTC day.
-- The delivery state is separate from the observation and never affects the ledger.
CREATE TABLE manager_days (
  day TEXT PRIMARY KEY CHECK (day GLOB '????-??-??' AND date(day,'+0 days') IS day),
  captured_at TEXT NOT NULL CHECK (day < substr(captured_at,1,10)),
  snapshot TEXT NOT NULL CHECK (json_valid(snapshot) AND json_extract(snapshot,'$.day') IS day),
  delivery TEXT NOT NULL CHECK (delivery IN ('off','invalid','sending','sent','failed'))
) STRICT;
CREATE TRIGGER manager_snapshot_fixed BEFORE UPDATE OF day,captured_at,snapshot ON manager_days
BEGIN SELECT RAISE(ABORT,'manager snapshot is immutable'); END;

-- Short owner-entered public-safe labels only. No review notes or free-form payloads.
CREATE TABLE manager_events (
  occurred_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
    CHECK (strftime('%Y-%m-%dT%H:%M:%fZ',occurred_at,'+0 days') IS occurred_at),
  kind TEXT NOT NULL CHECK (kind IN ('decision','deployment')),
  label TEXT NOT NULL CHECK (length(label) BETWEEN 3 AND 80
    AND label NOT GLOB '*[^a-z0-9 -]*' AND label GLOB '[a-z]*'),
  PRIMARY KEY (kind,label)
) STRICT;
CREATE INDEX manager_event_time ON manager_events(occurred_at);

-- Subset of the existing gross discovery counters. Never store headers or identities.
CREATE TABLE manager_marked_counts (
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  event TEXT NOT NULL CHECK (event IN ('restSearch','mcpSearch','zeroResults','sampleQuote',
    'recordQuote','publicInit','enrolledInit','enrolledTool','publicGet')),
  count INTEGER NOT NULL CHECK (count>0),
  PRIMARY KEY(day,event)
) STRICT, WITHOUT ROWID;
