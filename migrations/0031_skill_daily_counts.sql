-- Daily totals only. Attribution is voluntary and cannot identify a session or wallet.
CREATE TABLE skill_daily_counts (
  day TEXT NOT NULL CHECK (day GLOB '????-??-??'),
  event TEXT NOT NULL CHECK (event IN ('downloads', 'searches', 'previews', 'quotes', 'purchases')),
  count INTEGER NOT NULL CHECK (count > 0),
  PRIMARY KEY (day, event)
) STRICT, WITHOUT ROWID;
