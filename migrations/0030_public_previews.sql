-- Public editorial metadata, separate from paid content and its canonical hash.
CREATE TABLE version_public_previews (
  contribution_id TEXT NOT NULL,
  version INTEGER NOT NULL,
  environment TEXT NOT NULL CHECK(length(environment) BETWEEN 2 AND 80),
  summary TEXT NOT NULL CHECK(length(summary) BETWEEN 24 AND 240),
  created_at TEXT NOT NULL,
  PRIMARY KEY (contribution_id, version),
  FOREIGN KEY (contribution_id, version)
    REFERENCES contribution_versions (contribution_id, version) ON DELETE RESTRICT
) STRICT;
CREATE TRIGGER version_public_previews_no_update BEFORE UPDATE ON version_public_previews
BEGIN SELECT RAISE(ABORT, 'immutable public preview'); END;
CREATE TRIGGER version_public_previews_no_delete BEFORE DELETE ON version_public_previews
BEGIN SELECT RAISE(ABORT, 'immutable public preview'); END;

-- One-time editorial copy for three existing public catalog URLs. No rows on an empty DB.
WITH copy(id, environment, summary) AS (
  VALUES
    ('2a133649-17c0-4342-b778-1d3a72e287b1', 'GitHub Actions · actions/cache',
     'A workflow reports an empty or false cache-hit value, or reports a hit while expected files are missing on the runner.'),
    ('dc8c6de4-61c0-4487-84ec-70ed138cea60', 'Node.js · Undici · HTTP streaming',
     'An HTTP stream fails with UND_ERR_HEADERS_TIMEOUT or UND_ERR_BODY_TIMEOUT. The failure can occur before the response starts or while the client reads it.'),
    ('2e6e0a86-24bf-430f-979b-fc44b85210f9', 'Python · SQLAlchemy · asyncio',
     'An async ORM operation appears to succeed, then MissingGreenlet surfaces when an application serializes the object or reads an attribute after commit.')
)
INSERT INTO version_public_previews (contribution_id, version, environment, summary, created_at)
SELECT c.id, q.version, c.environment, c.summary, strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM copy c JOIN version_quality_states q ON q.contribution_id = c.id
WHERE q.version = 1 AND q.state = 'listed_unverified';
