-- Two columns that make inbound email processing recoverable and let the
-- reply limit count only automated answers.
--
-- claimed_at: when a webhook delivery started processing an inbound message.
-- A message stays in status 'received' until it is fully processed, so a
-- delivery that failed or crashed part way leaves the row 'received' with a
-- claim that either was released (NULL) or goes stale. The provider's retry
-- can then take the message over instead of being dropped as a duplicate.
-- Existing rows start NULL, so a message left 'received' by an earlier
-- failure is picked up again by its next retry.
--
-- automated: true on an outbound row answerLoops sent by itself (an automatic
-- answer or acknowledgement), false for replies a team member sent or
-- approved. Existing outbound rows default to false, because which of them
-- were automatic was never recorded; the reply limit looks back one hour, so
-- this only affects the first hour after the migration.
ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS claimed_at TEXT;
ALTER TABLE email_messages ADD COLUMN IF NOT EXISTS automated BOOLEAN NOT NULL DEFAULT FALSE;
