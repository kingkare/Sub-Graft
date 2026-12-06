CREATE TABLE IF NOT EXISTS subgraft_lock (id INTEGER PRIMARY KEY, flag INTEGER NOT NULL);
INSERT INTO subgraft_lock (id, flag) VALUES (1, 0) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS subgraft_workspace (
  id TEXT PRIMARY KEY,
  manage_digest TEXT UNIQUE NOT NULL,
  owner TEXT NOT NULL,
  touched BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS subgraft_workspace_touched ON subgraft_workspace (touched);

CREATE TABLE IF NOT EXISTS subgraft_publication (
  id TEXT PRIMARY KEY,
  workspace_id TEXT REFERENCES subgraft_workspace (id) ON DELETE CASCADE,
  read_digest TEXT UNIQUE NOT NULL,
  manage_digest TEXT UNIQUE NOT NULL,
  owner TEXT NOT NULL,
  client TEXT NOT NULL,
  version INTEGER NOT NULL,
  created BIGINT NOT NULL,
  last_used BIGINT NOT NULL,
  built BIGINT NOT NULL,
  built_version INTEGER NOT NULL,
  lease_until BIGINT NOT NULL,
  lease TEXT NOT NULL,
  binding TEXT NOT NULL,
  config TEXT NOT NULL,
  artifact TEXT NOT NULL,
  bytes BIGINT NOT NULL,
  source_count INTEGER NOT NULL,
  source_versions TEXT NOT NULL DEFAULT '{}'
);
CREATE UNIQUE INDEX IF NOT EXISTS subgraft_publication_workspace_client
  ON subgraft_publication (workspace_id, client)
  WHERE workspace_id IS NOT NULL;
DROP INDEX IF EXISTS subgraft_publication_owner;
CREATE INDEX IF NOT EXISTS subgraft_publication_owner_client ON subgraft_publication (owner, client);
CREATE INDEX IF NOT EXISTS subgraft_publication_activity ON subgraft_publication (last_used, created);

CREATE TABLE IF NOT EXISTS subgraft_source_snapshot (
  id TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  updated BIGINT NOT NULL,
  lease TEXT NOT NULL,
  lease_until BIGINT NOT NULL,
  bytes BIGINT NOT NULL,
  payload TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS subgraft_source_snapshot_expiry ON subgraft_source_snapshot (updated, lease_until);

CREATE TABLE IF NOT EXISTS subgraft_cleanup (
  id TEXT PRIMARY KEY,
  binding TEXT NOT NULL,
  object_key TEXT NOT NULL,
  due BIGINT NOT NULL,
  attempts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS subgraft_cleanup_due ON subgraft_cleanup (due);
