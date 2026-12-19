-- Each user has at most one membership per org.
--
-- memberships had no uniqueness on (user_id, org_id), so the same person could
-- end up with two rows for one org. This collapses any such duplicates to a
-- single row and then adds the unique index that keeps it that way, plus an
-- index for the per-org member lookups.
--
-- Which row is kept, per (user_id, org_id): the one with the highest role
-- (owner, then admin, then member), and among equal roles the earliest
-- created (lowest id as the final tie-break). Nothing references
-- memberships.id by foreign key, so removing the extra rows touches nothing
-- else.
--
-- The lock, the cleanup and the unique index run as one statement (a DO
-- block), so no new duplicate can be written between the cleanup and the
-- index being built. IF NOT EXISTS keeps a re-run a no-op.
DO $$
BEGIN
  LOCK TABLE memberships IN SHARE ROW EXCLUSIVE MODE;

  DELETE FROM memberships m
  USING (
    SELECT id,
           ROW_NUMBER() OVER (
             PARTITION BY user_id, org_id
             ORDER BY CASE role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,
                      created_at,
                      id
           ) AS rn
    FROM memberships
  ) ranked
  WHERE m.id = ranked.id
    AND ranked.rn > 1;

  CREATE UNIQUE INDEX IF NOT EXISTS memberships_user_org_unique
    ON memberships (user_id, org_id);
END $$;
--> statement-breakpoint
-- Member lists, the owner lookup and org-wide removal all filter by org_id.
-- user_id lookups are covered by the unique index's leading column.
CREATE INDEX IF NOT EXISTS idx_memberships_org_id ON memberships (org_id);
