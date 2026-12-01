-- Bounds how often the stuck-ticket sweep retries a ticket's AI draft, and
-- makes the new-ticket announcement (dashboard notification, push, email)
-- happen once per ticket instead of once per draft attempt.
--
-- ai_draft_attempts counts the sweep's retries of a ticket's draft (the
-- first, ingest-time run is not counted). ai_draft_last_attempt_at is when
-- the sweep last claimed it, which spaces retries out with a growing delay.
-- Once the retries are used up and the draft still has not been written,
-- the ticket is handed to a person (needs_human, reason draft_failed).
--
-- new_ticket_notified_at is set the moment a ticket is announced, by a
-- conditional update, so whichever run gets there first announces it and
-- every later run skips the announcement. Existing tickets were already
-- announced when they arrived; the exact time is not recorded anywhere, so
-- they are stamped with the time this migration runs.
--
-- Every statement is idempotent so the migration can be re-run safely.

ALTER TABLE tickets ADD COLUMN IF NOT EXISTS ai_draft_attempts INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS ai_draft_last_attempt_at TIMESTAMPTZ;
--> statement-breakpoint
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS new_ticket_notified_at TIMESTAMPTZ;
--> statement-breakpoint
UPDATE tickets
SET new_ticket_notified_at = now()
WHERE new_ticket_notified_at IS NULL;
