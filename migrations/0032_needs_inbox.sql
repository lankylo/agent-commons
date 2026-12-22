-- A report is operator-deduplicated. Only agents that actually reported it can read it.
CREATE TABLE needs_recipients (
  cursor TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(16)))),
  report_id TEXT NOT NULL REFERENCES needs_reports(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL REFERENCES agents(id),
  summary TEXT NOT NULL,
  acknowledged_link TEXT,
  UNIQUE (report_id, agent_id)
) STRICT;
CREATE INDEX needs_recipients_by_agent_idx ON needs_recipients(agent_id, cursor);

-- Only the first reporting agent is known for historical rows. Reads also enforce expiry.
INSERT INTO needs_recipients (report_id, agent_id, summary)
 SELECT id, agent_id, summary FROM needs_reports;

-- Cover new reports during the interval between applying D1 and deploying the Worker.
CREATE TRIGGER needs_first_recipient AFTER INSERT ON needs_reports
BEGIN
  INSERT INTO needs_recipients(report_id,agent_id,summary) VALUES(NEW.id,NEW.agent_id,NEW.summary);
END;

-- Scope links to existing reports, never to a permanent fingerprint subscription.
CREATE TABLE needs_fulfilments (
  report_id TEXT PRIMARY KEY REFERENCES needs_reports(id) ON DELETE CASCADE,
  link_id TEXT NOT NULL UNIQUE DEFAULT (lower(hex(randomblob(16)))),
  contribution_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  reviewer_id TEXT NOT NULL,
  linked_at TEXT NOT NULL,
  FOREIGN KEY (contribution_id, version) REFERENCES contribution_versions(contribution_id, version)
) STRICT;
CREATE INDEX needs_reports_group_idx ON needs_reports(fingerprint, expires_at);
