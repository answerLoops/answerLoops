-- Add last_checked_at to track when the auto-sync sweep last checked each repo.
-- This ensures the sweep rotates through all candidates rather than always
-- picking the oldest kb_last_synced repos, which can get stuck if a repo
-- never has new commits and its kb_last_synced never moves forward.
ALTER TABLE github_repos ADD COLUMN IF NOT EXISTS last_checked_at text;
