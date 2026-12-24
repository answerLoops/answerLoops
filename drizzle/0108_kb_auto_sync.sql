-- How often a connected knowledge-base source (a GitHub docs repo, a Notion
-- workspace) is re-synced on its own, in days. NULL means off. The allowed
-- values are 5, 10 and 30.
--
-- Rows that exist when this runs get NULL, so nothing starts syncing on a
-- schedule until an owner turns it on. Sources connected afterwards default to
-- every 5 days. The statements can be applied twice.
ALTER TABLE github_repos ADD COLUMN IF NOT EXISTS sync_interval_days integer;
ALTER TABLE github_repos ALTER COLUMN sync_interval_days SET DEFAULT 5;
ALTER TABLE notion_connections ADD COLUMN IF NOT EXISTS sync_interval_days integer;
ALTER TABLE notion_connections ALTER COLUMN sync_interval_days SET DEFAULT 5;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'github_repos_sync_interval_days_check') THEN
    ALTER TABLE github_repos ADD CONSTRAINT github_repos_sync_interval_days_check
      CHECK (sync_interval_days IS NULL OR sync_interval_days IN (5, 10, 30));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'notion_connections_sync_interval_days_check') THEN
    ALTER TABLE notion_connections ADD CONSTRAINT notion_connections_sync_interval_days_check
      CHECK (sync_interval_days IS NULL OR sync_interval_days IN (5, 10, 30));
  END IF;
END $$;
