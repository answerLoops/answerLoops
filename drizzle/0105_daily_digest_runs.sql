-- Daily email runs, deliveries, AI Chat limit events and the canary marker (#833).
--
-- digest_runs: one row per workspace per local date the daily email was due.
--   org_id        the workspace. Deleted with it.
--   local_date    the New York date the run is for, as 'YYYY-MM-DD'. UNIQUE with org_id, so only the first
--                 claim for a day (INSERT ... ON CONFLICT DO NOTHING) builds.
--   status        'building' while the counts are worked out, 'built' once
--                 they are stored and the deliveries are written,
--                 'skipped_empty' when every line was zero and nothing was
--                 sent, 'no_recipients' when nobody was eligible to get it.
--   counts        the checklist counts, frozen when the run is built. Every
--                 send and retry for this run uses them. NULL until built.
--   window_start  the start of the period the "since the last email" lines
--                 cover. NULL until built.
--   window_end    the end of that period: a little before built_at, so a row
--                 committed shortly after its own timestamp still lands in a
--                 window. The next run's window starts at the window_end of
--                 the latest run that reached someone, so every row falls in
--                 exactly one window. NULL until built.
--   built_at      when the counts were frozen. NULL until built.
--   created_at    when the run was claimed.
--
-- digest_deliveries: one row per person a built run is sent to.
--   run_id           the run. Deleted with it.
--   user_id          the person. Deleted with them. UNIQUE with run_id, so
--                    nobody gets the same day's email twice.
--   status           'pending' until the first try, 'sent', 'failed' (tried
--                    again on later sweeps that day), or 'skipped' when the
--                    person was no longer eligible at send time.
--   attempts         how many sends were tried.
--   last_attempt_at  when the last send was tried. NULL before the first.
--   sent_at          when the send went through. NULL until then.
--
-- widget_daily_limit_events: each time a workspace's AI Chat neared or
-- reached its daily limit, so the daily email can list it.
--   org_id           the workspace. Deleted with it.
--   kind             'near' or 'reached'.
--   daily_limit      the limit in force at the time.
--   window_reset_at  when the daily answer counter's window that this
--                    happened in resets. UNIQUE with org_id and kind, so each
--                    kind is recorded at most once per window, however many
--                    requests arrive past the threshold and even if the limit
--                    changes during the window.
--   created_at       when it happened.
--
-- kb_canary_questions.drift_reported_at: when this canary's current drift
-- was listed in a daily email. NULL while it has not been. Cleared when the
-- canary passes again, so its next drift is listed once more.
-- kb_canary_questions.drift_reported_run_id: the run that listed it. Set NULL
--   if that run is deleted.
--
-- widget_leads.digest_run_id: the daily email run that listed this lead, set
--   with notified_at. NULL for a lead no run has listed, including leads the
--   older lead emails marked. Set NULL if that run is deleted.
--
-- Both run ids exist so a run that reached nobody (every send failed, or
-- every recipient was skipped) can hand its leads and canaries back: the
-- next run clears the markers that carry that run's id, and lists them again.
-- Each has a partial index on the rows that carry a run id, so clearing them
-- (a run handing items back, or ON DELETE SET NULL when a workspace and its
-- runs are deleted) never scans the whole table.
--
-- Launch cutoff: canaries already in drift when this migration runs had
-- their alert sent by the drift email the daily email replaces. The last
-- statement marks them as reported, so the first daily email does not list
-- them again. A canary already marked keeps its time.
--
-- Leads need no cutoff. The leads line uses the existing
-- widget_leads.notified_at marker, so leads the old emails already reported
-- stay reported, and any lead nobody was told about shows up in the first
-- daily email.
--
-- The UNIQUE and CHECK constraints are declared inside each CREATE TABLE IF
-- NOT EXISTS, so they are created with their table and never added twice.
-- The one exception is the limit events' per-window UNIQUE, which is added by
-- its own statement, guarded by name and table, so it is never added twice.
--
-- Every statement can be applied twice.
CREATE TABLE IF NOT EXISTS digest_runs (
  id SERIAL PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  local_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'building',
  counts JSONB,
  window_start TIMESTAMPTZ,
  window_end TIMESTAMPTZ,
  built_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT digest_runs_org_local_date_unique UNIQUE (org_id, local_date),
  CONSTRAINT digest_runs_status_check CHECK (status IN ('building', 'built', 'skipped_empty', 'no_recipients'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_digest_runs_org_built ON digest_runs (org_id, built_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS digest_deliveries (
  id SERIAL PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES digest_runs(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  last_attempt_at TIMESTAMPTZ,
  sent_at TIMESTAMPTZ,
  CONSTRAINT digest_deliveries_run_user_unique UNIQUE (run_id, user_id),
  CONSTRAINT digest_deliveries_status_check CHECK (status IN ('pending', 'sent', 'failed', 'skipped'))
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_digest_deliveries_open ON digest_deliveries (run_id) WHERE status IN ('pending', 'failed');
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS widget_daily_limit_events (
  id SERIAL PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  daily_limit INTEGER NOT NULL,
  window_reset_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT widget_daily_limit_events_kind_check CHECK (kind IN ('near', 'reached'))
);
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'widget_daily_limit_events_org_kind_window_unique'
      AND conrelid = 'widget_daily_limit_events'::regclass
  ) THEN
    ALTER TABLE widget_daily_limit_events
      ADD CONSTRAINT widget_daily_limit_events_org_kind_window_unique UNIQUE (org_id, kind, window_reset_at);
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_widget_daily_limit_events_org ON widget_daily_limit_events (org_id, created_at);
--> statement-breakpoint
ALTER TABLE kb_canary_questions ADD COLUMN IF NOT EXISTS drift_reported_at TIMESTAMPTZ;
--> statement-breakpoint
ALTER TABLE kb_canary_questions ADD COLUMN IF NOT EXISTS drift_reported_run_id INTEGER REFERENCES digest_runs(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE widget_leads ADD COLUMN IF NOT EXISTS digest_run_id INTEGER REFERENCES digest_runs(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_widget_leads_digest_run ON widget_leads (digest_run_id) WHERE digest_run_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_canary_questions_drift_run ON kb_canary_questions (drift_reported_run_id) WHERE drift_reported_run_id IS NOT NULL;
--> statement-breakpoint
UPDATE kb_canary_questions SET drift_reported_at = now() WHERE drift_state = 'alerted' AND drift_reported_at IS NULL;
