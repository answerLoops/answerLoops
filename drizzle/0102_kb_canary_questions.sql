-- Canary questions (#712): a short list of questions a workspace pins, each
-- with the phrases its answer material must and must not contain. After a
-- knowledge-base sync, an embedding change, or on demand, each one is run
-- through the same retrieval the live answer path uses and judged pass or
-- fail. See lib/kb/canary.ts (the matching rules) and lib/kb/canary-runner.ts.
--
-- kb_canary_questions holds the owner-written canaries. Phrases are JSON arrays
-- of strings.
--
-- kb_canary_runs is one row per run, linked to the sync job that triggered
-- it when there is one. At most one run per workspace is 'running' at a time.
--
-- kb_canary_results is one row per canary per run: the outcome, the phrases
-- that were missing, the stale phrases found and where, and the ids of the
-- articles retrieval returned. No customer conversation content is stored.
--
-- All three are new tables, so nothing changes for an existing workspace. The
-- statements can be applied twice.
CREATE TABLE IF NOT EXISTS kb_canary_questions (
  id SERIAL PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  question TEXT NOT NULL,
  must_include JSONB NOT NULL DEFAULT '[]'::jsonb,
  must_not_include JSONB NOT NULL DEFAULT '[]'::jsonb,
  note TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_canary_questions_org ON kb_canary_questions (org_id, id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_canary_runs (
  id SERIAL PRIMARY KEY,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  trigger TEXT NOT NULL CHECK (trigger IN ('sync', 'embedding_change', 'manual')),
  sync_job_id INTEGER REFERENCES kb_sync_jobs(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'skipped', 'failed')),
  skip_reason TEXT,
  total INTEGER NOT NULL DEFAULT 0,
  passed INTEGER NOT NULL DEFAULT 0,
  failed INTEGER NOT NULL DEFAULT 0,
  errored INTEGER NOT NULL DEFAULT 0,
  started_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_canary_runs_org ON kb_canary_runs (org_id, id DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS kb_canary_runs_one_running ON kb_canary_runs (org_id) WHERE status = 'running';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_canary_results (
  id SERIAL PRIMARY KEY,
  run_id INTEGER NOT NULL REFERENCES kb_canary_runs(id) ON DELETE CASCADE,
  canary_id INTEGER NOT NULL REFERENCES kb_canary_questions(id) ON DELETE CASCADE,
  org_id INTEGER NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  outcome TEXT NOT NULL CHECK (outcome IN ('pass', 'fail', 'error')),
  missing JSONB NOT NULL DEFAULT '[]'::jsonb,
  stale JSONB NOT NULL DEFAULT '[]'::jsonb,
  article_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (run_id, canary_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_canary_results_canary ON kb_canary_results (canary_id, run_id DESC);
