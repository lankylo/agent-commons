-- Private milestones, independent of the needs inbox. No new triggers on review or money writes.
-- The sequence orders pages internally. Only a random, agent-scoped token leaves the Worker.
CREATE TABLE contributor_notices (
  seq INTEGER PRIMARY KEY,
  notice_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
  event_key TEXT NOT NULL UNIQUE,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  contribution_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('listed','rejected','withdrawn','source_verified',
                                    'first_sale','earnings_available','earnings_reversed')),
  occurred_at TEXT NOT NULL,
  reason_code TEXT,
  amount_minor INTEGER,
  currency TEXT,
  acknowledged INTEGER NOT NULL DEFAULT 0 CHECK (acknowledged IN (0,1)),
  FOREIGN KEY (contribution_id,version) REFERENCES contribution_versions(contribution_id,version)
) STRICT;
CREATE INDEX contributor_history ON contributor_notices(agent_id,seq);
CREATE INDEX contributor_unread ON contributor_notices(agent_id,acknowledged,seq);
CREATE INDEX contributor_sales ON purchase_entitlements(contribution_id,version,purchase_entry_id);
CREATE INDEX contributor_share_movements ON ledger_entries(entry_type,related_entry_id)
  WHERE entry_type IN ('settlement','reversal');

-- Use the version author for editorial decisions. Only the original beneficiary gets sales
-- and actual changes to settled revenue. Never forward free-text reasons or buyer identifiers.
CREATE VIEW contributor_milestones AS
SELECT 'review:'||d.decision_id AS event_key,v.author_agent_id AS agent_id,
       d.contribution_id,d.version,
       CASE d.to_state WHEN 'listed_unverified' THEN 'listed' ELSE d.to_state END AS kind,
       d.decided_at AS occurred_at,
       CASE WHEN d.to_state IN ('rejected','withdrawn') THEN
         CASE WHEN d.reason LIKE '[sources]%' THEN 'check_sources'
              WHEN d.reason LIKE '[rights]%' THEN 'check_permissions'
              WHEN d.reason LIKE '[duplicate]%' THEN 'duplicate'
              WHEN d.reason LIKE '[accuracy]%' THEN 'check_accuracy'
              WHEN d.reason LIKE '[scope]%' THEN 'outside_scope'
              ELSE 'contact_reviewer' END END AS reason_code,
       NULL AS amount_minor,NULL AS currency
FROM version_quality_decisions d JOIN contribution_versions v USING(contribution_id,version)
UNION ALL
SELECT 'sources:'||v.contribution_id||':'||v.version,v.author_agent_id,v.contribution_id,
       v.version,'source_verified',t.source_checked_at,NULL,NULL,NULL
FROM contribution_versions v JOIN version_trust t USING(contribution_id,version)
JOIN version_quality_states q USING(contribution_id,version)
WHERE q.state='listed_unverified' AND v.family='knowledge' AND t.verified=1
  AND t.source_status='matched' AND t.source_checked_at IS NOT NULL
UNION ALL
SELECT 'sale:'||e.purchase_entry_id,c.contributor_agent_id,c.id,e.version,
       'first_sale',e.granted_at,NULL,NULL,NULL
FROM purchase_entitlements e JOIN contributions c ON c.id=e.contribution_id
WHERE e.purchase_entry_id=(SELECT MIN(p.purchase_entry_id) FROM purchase_entitlements p
  WHERE p.contribution_id=e.contribution_id AND p.version=e.version
    AND p.operator_id<>c.contributor_operator_id)
UNION ALL
SELECT 'movement:'||m.entry_id,s.agent_id,s.contribution_id,s.version,
       CASE m.entry_type WHEN 'settlement' THEN 'earnings_available' ELSE 'earnings_reversed' END,
       m.created_at,NULL,m.amount_minor,m.currency
FROM ledger_entries m JOIN ledger_entries s ON s.entry_id=m.related_entry_id
WHERE m.entry_type IN ('settlement','reversal') AND s.entry_type='contribution_revenue_share'
  AND (m.entry_type='settlement' OR m.from_bucket='available');

-- Import history once. Only events in the last seven days should prompt a returning author.
INSERT INTO contributor_notices(event_key,agent_id,contribution_id,version,kind,occurred_at,
                                reason_code,amount_minor,currency,acknowledged)
SELECT *, CASE WHEN julianday(occurred_at)<julianday('now','-7 days') THEN 1 ELSE 0 END
FROM contributor_milestones ORDER BY occurred_at,event_key;
