-- Track when the hourly auto-sync sweep last checked a GitHub repo and which
-- branch head commit it observed, so the sweep rotates fairly through repos
-- and avoids re-queueing an unchanged head after a partial/KB-full sync while
-- still allowing the saved day interval to trigger periodic fallback syncs.
ALTER TABLE github_repos ADD COLUMN IF NOT EXISTS last_checked_at text;
ALTER TABLE github_repos ADD COLUMN IF NOT EXISTS last_checked_commit text;
