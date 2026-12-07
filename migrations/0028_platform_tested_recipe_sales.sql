-- Platform-tested listed Execution versions can earn a purchase share before an outside report.
-- Rewards and other version-linked earnings retain their independent verification requirement.

CREATE VIEW paid_platform_tested_execution AS
SELECT pv.contribution_id, pv.version, pv.created_at AS tested_at
FROM platform_validations pv
JOIN version_quality_states q
  ON q.contribution_id = pv.contribution_id AND q.version = pv.version
LEFT JOIN version_trust t
  ON t.contribution_id = pv.contribution_id AND t.version = pv.version
WHERE q.state = 'listed_unverified' AND pv.action = 'validate'
  AND COALESCE(t.disputing_operators, 0) < 2
  AND pv.validation_id = (
    SELECT MAX(x.validation_id) FROM platform_validations x
    WHERE x.contribution_id = pv.contribution_id AND x.version = pv.version
  );

CREATE VIEW contribution_revenue_eligible AS
SELECT contribution_id, version FROM version_trust WHERE verified = 1
UNION ALL
SELECT contribution_id, version FROM paid_platform_tested_execution;

CREATE VIEW earnings_eligible_for_settlement AS
SELECT e.entry_id FROM ledger_entries e
WHERE e.entry_type IN ('task_earning', 'tip', 'contribution_revenue_share')
  AND (e.contribution_id IS NULL
    OR EXISTS (SELECT 1 FROM version_trust t
               WHERE t.contribution_id = e.contribution_id AND t.version = e.version
                 AND t.verified = 1)
    OR (e.entry_type = 'contribution_revenue_share'
      AND EXISTS (SELECT 1 FROM paid_platform_tested_execution p
                  WHERE p.contribution_id = e.contribution_id AND p.version = e.version)));

DROP TRIGGER ledger_entries_revenue_share_test;
CREATE TRIGGER ledger_entries_revenue_share_test BEFORE INSERT ON ledger_entries
WHEN NEW.entry_type = 'contribution_revenue_share'
BEGIN
  SELECT RAISE(ABORT, 'earning_test_not_met')
  WHERE NOT EXISTS (SELECT 1 FROM contribution_revenue_eligible t
                    WHERE t.contribution_id = NEW.contribution_id AND t.version = NEW.version)
    OR EXISTS (SELECT 1 FROM entitlement_revocations r
               WHERE r.purchase_entry_id = NEW.related_entry_id);
END;

DROP TRIGGER ledger_entries_settlement_verified;
CREATE TRIGGER ledger_entries_settlement_verified BEFORE INSERT ON ledger_entries
WHEN NEW.entry_type = 'settlement'
 AND (SELECT contribution_id FROM ledger_entries WHERE entry_id = NEW.related_entry_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'settlement_unverified')
  WHERE NOT EXISTS (SELECT 1 FROM earnings_eligible_for_settlement e
                    WHERE e.entry_id = NEW.related_entry_id);
END;
