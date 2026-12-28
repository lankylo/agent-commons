-- Optional analytics only. No triggers on the receipt, licence or payment paths.
-- At most one paid counter per licence, UTC day and 30-day age band. All other
-- buckets use key 0. No request, wallet, agent, query or precise read time.
CREATE TABLE manager_reads (
  day TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('paid','own','internal','marked','other','prior')),
  purchase_id INTEGER NOT NULL,
  band INTEGER NOT NULL CHECK (band>=0),
  reads INTEGER NOT NULL CHECK (reads>=0),
  PRIMARY KEY(day,kind,purchase_id,band),
  CHECK ((kind IN ('paid','prior') AND purchase_id>0)
      OR (kind NOT IN ('paid','prior') AND purchase_id=0 AND band=0)),
  CHECK ((kind='prior' AND day='' AND reads=0 AND band=0)
      OR (kind<>'prior' AND day GLOB '????-??-??' AND reads>0))
) STRICT, WITHOUT ROWID;
CREATE INDEX manager_reads_licence ON manager_reads(purchase_id,band,day) WHERE purchase_id>0;

-- Old receipts contain no date. Remember previous access without inventing
-- daily volume. Multiple agents under a licence still count as one operator.
INSERT INTO manager_reads(day,kind,purchase_id,band,reads)
SELECT '', 'prior', p.purchase_entry_id, 0, 0 FROM purchase_entitlements p
WHERE EXISTS (
 SELECT 1 FROM retrieval_receipts r JOIN agents a ON a.id=r.agent_id
 WHERE a.operator_id=p.operator_id AND r.contribution_id=p.contribution_id AND r.version=p.version
);
