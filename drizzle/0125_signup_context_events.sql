CREATE TABLE signup_context_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id integer NOT NULL UNIQUE REFERENCES orgs(id) ON DELETE CASCADE,
  context uuid NOT NULL,
  email_digest text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX signup_context_events_created_idx ON signup_context_events (created_at);
--> statement-breakpoint
ALTER TABLE signup_context_events ENABLE ROW LEVEL SECURITY;
