-- Canary question alerts and the optional review hold (#712).
--
-- kb_canary_questions.drift_state tracks whether a canary may raise an alert:
--   'new'     never passed since it was added or last edited; a failure here
--             is not drift, so it raises nothing.
--   'passing' its last decided result was a pass; the next failure after a
--             sync or an embedding change raises one alert.
--   'alerted' that alert went out; later failures stay quiet until it passes
--             again and returns to 'passing'.
-- Existing canaries whose latest decided result is a pass, recorded after
-- their last edit, start as 'passing', so drift right after this migration
-- is still reported.
--
-- orgs.canary_holds_auto_replies is the owner's choice to hold automatic
-- replies for review while any canary is failing. Off for every workspace.
--
-- ai_assessments.held_reason records why a confident answer was held when the
-- reason is not the channel's own Automatic Deflections switch, so the ticket
-- can say so. NULL for every existing row.
--
-- Every statement can be applied twice.
ALTER TABLE kb_canary_questions ADD COLUMN IF NOT EXISTS drift_state TEXT NOT NULL DEFAULT 'new';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'kb_canary_questions_drift_state_check') THEN
    ALTER TABLE kb_canary_questions
      ADD CONSTRAINT kb_canary_questions_drift_state_check CHECK (drift_state IN ('new', 'passing', 'alerted'));
  END IF;
END $$;
--> statement-breakpoint
UPDATE kb_canary_questions q
SET drift_state = 'passing'
FROM (
  SELECT DISTINCT ON (canary_id) canary_id, outcome, created_at
  FROM kb_canary_results
  WHERE outcome IN ('pass', 'fail')
  ORDER BY canary_id, run_id DESC
) latest
WHERE latest.canary_id = q.id
  AND q.drift_state = 'new'
  AND latest.outcome = 'pass'
  AND latest.created_at >= q.updated_at;
--> statement-breakpoint
ALTER TABLE orgs ADD COLUMN IF NOT EXISTS canary_holds_auto_replies BOOLEAN NOT NULL DEFAULT FALSE;
--> statement-breakpoint
ALTER TABLE ai_assessments ADD COLUMN IF NOT EXISTS held_reason TEXT;
