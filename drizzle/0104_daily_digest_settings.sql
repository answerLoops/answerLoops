-- Daily email schedule and recipients (#833).
--
-- Every workspace's daily email goes out at 08:45 New York time (set in
-- lib/digest/schedule.ts). Each workspace picks which days:
--   orgs.digest_days       'every_day', or 'weekdays' for Monday to Friday in
--                          New York time. 'every_day' for every workspace.
--   orgs.digest_since      when the workspace's daily email starts counting.
--                          Nothing before it is ever reported. Existing
--                          workspaces get the time this migration runs; new
--                          ones get their creation time.
--
-- Who gets it:
--   memberships.digest_approved   an admin added this member to the daily
--                                 email. Owners and admins get it without
--                                 this. FALSE for every membership.
--   memberships.digest_opted_out  this person turned the daily email off for
--                                 this workspace. FALSE for every membership.
--
-- The CHECK guard looks the constraint up on this table only, so a constraint
-- of the same name on another schema's orgs table cannot skip it.
--
-- Every statement can be applied twice.
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS digest_days TEXT NOT NULL DEFAULT 'every_day';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'orgs_digest_days_check' AND conrelid = 'orgs'::regclass
  ) THEN
    ALTER TABLE orgs
      ADD CONSTRAINT orgs_digest_days_check CHECK (digest_days IN ('every_day', 'weekdays'));
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS digest_since TIMESTAMPTZ NOT NULL DEFAULT now();
--> statement-breakpoint
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS digest_approved BOOLEAN NOT NULL DEFAULT FALSE;
--> statement-breakpoint
ALTER TABLE memberships ADD COLUMN IF NOT EXISTS digest_opted_out BOOLEAN NOT NULL DEFAULT FALSE;
