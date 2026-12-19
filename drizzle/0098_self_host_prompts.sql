-- The occasional prompts owners and admins see on self-hosted installs: a
-- request to star the repository, and later one to share feedback. See
-- lib/self-host-prompts/ and lib/db/queries/self-host-prompts.ts.
--
-- self_host_prompt_state holds one row per person per ask ('star' or
-- 'feedback'), so answering one ask never silences the other: when they chose
-- "Not now" (snoozed_at, which hides that ask for 60 days), when they chose
-- "Don't ask again" (dismissed_at, permanent), when they followed the link
-- (clicked_at, permanent), and which moment of that ask they were last shown
-- and when. A moment is never shown twice, so last_moment only moves forward.
--
-- self_host_prompt_clicks is a running count of link clicks per moment. It
-- holds no user ids.
--
-- Both are new tables, so nothing changes for an existing install. The
-- statements can be applied twice.
CREATE TABLE IF NOT EXISTS self_host_prompt_state (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  ask TEXT NOT NULL CHECK (ask IN ('star', 'feedback')),
  snoozed_at TIMESTAMPTZ,
  dismissed_at TIMESTAMPTZ,
  clicked_at TIMESTAMPTZ,
  last_moment TEXT CHECK (last_moment IN ('first_answer', 'milestone_25', 'milestone_50')),
  last_moment_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, ask)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS self_host_prompt_clicks (
  moment TEXT PRIMARY KEY CHECK (moment IN ('first_answer', 'milestone_25', 'milestone_50')),
  clicks INTEGER NOT NULL DEFAULT 0,
  last_clicked_at TIMESTAMPTZ
);
