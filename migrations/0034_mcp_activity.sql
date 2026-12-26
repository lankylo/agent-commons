-- Fixed daily counters only. No session, wallet, record, query, client or error text.
CREATE TABLE mcp_daily_counts (
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  endpoint TEXT NOT NULL CHECK (endpoint IN ('public','enrolled')),
  stage TEXT NOT NULL CHECK (stage IN (
    'transport','initialize','initialized','discover','list','search','get','other','unknown'
  )),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'request','success','empty','unchanged','quote','settled','paymentRequired',
    'paymentRejected','auth','forbidden','headers','invalid','notFound','tooLarge',
    'limited','unavailable','refused','unknownTool'
  )),
  count INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY (day, endpoint, stage, outcome)
) STRICT, WITHOUT ROWID;
