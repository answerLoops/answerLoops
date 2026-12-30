-- When a person's approval started sending a draft (ai_draft_status 'sending').
-- It tells how long the send has been running, which updated_at can't because
-- it changes for other reasons, and it identifies the attempt, so a slow first
-- send can't overwrite a newer one. Null whenever nothing is being sent.
-- Idempotent, so the migration can be re-run safely.

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS ai_draft_sending_started_at TIMESTAMPTZ;
