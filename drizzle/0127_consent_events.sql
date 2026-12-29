CREATE TABLE IF NOT EXISTS consent_events (
  id bigserial PRIMARY KEY,
  consent_id uuid,
  choice text NOT NULL CHECK (choice IN ('accepted', 'declined', 'withdrawn')),
  notice_version text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS consent_events_created_idx ON consent_events (created_at);
--> statement-breakpoint
ALTER TABLE consent_events ENABLE ROW LEVEL SECURITY;
