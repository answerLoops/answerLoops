-- A generated FAQ is a draft until an owner or admin publishes it
-- (lib/db/queries/faq.ts, app/api/faq). Only published snapshots are served:
-- on the FAQ page as the live FAQ, and through the agent API and MCP get_faq.
--
--  - 'draft': generated and waiting for review. At most one per workspace
--    (uniq_faq_snapshots_org_draft); generating again replaces it, and
--    discarding deletes it.
--  - 'published': the FAQ the workspace serves. The newest one by
--    published_at (or generated_at for snapshots published before review
--    existed) is the live FAQ.
--
-- Every existing snapshot was already being served, so the column is added
-- with 'published' for existing rows and only then defaults to 'draft' for new
-- ones. published_at and published_by say when and by whom (cleared if the
-- user is deleted). Safe to re-run.

ALTER TABLE faq_snapshots
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published',
  ADD COLUMN IF NOT EXISTS published_at TEXT,
  ADD COLUMN IF NOT EXISTS published_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE faq_snapshots ALTER COLUMN status SET DEFAULT 'draft';
--> statement-breakpoint
ALTER TABLE faq_snapshots DROP CONSTRAINT IF EXISTS faq_snapshots_status_check;
--> statement-breakpoint
ALTER TABLE faq_snapshots ADD CONSTRAINT faq_snapshots_status_check CHECK (status IN ('draft', 'published'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_faq_snapshots_org_status ON faq_snapshots (org_id, status);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uniq_faq_snapshots_org_draft ON faq_snapshots (org_id) WHERE status = 'draft';
