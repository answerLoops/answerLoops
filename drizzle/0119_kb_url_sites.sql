CREATE TABLE IF NOT EXISTS kb_url_sites (
  id serial PRIMARY KEY,
  org_id integer NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  root_url text NOT NULL,
  host text NOT NULL CHECK (host <> '' AND host = lower(host) AND right(host, 1) <> '.' AND host !~ '[[:space:]]'),
  path_prefix text NOT NULL,
  exclude_patterns text[] NOT NULL DEFAULT '{}',
  page_cap integer NOT NULL CHECK (page_cap >= 0),
  pages_found integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deleting')),
  batch_seq integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_mapped_at timestamptz,
  last_synced_at timestamptz,
  last_crawl_fallback_at timestamptz,
  UNIQUE (org_id, host, path_prefix),
  UNIQUE (id, org_id),
  UNIQUE (id, org_id, host)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_url_sites_host ON kb_url_sites (host);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_url_batches (
  site_id integer NOT NULL REFERENCES kb_url_sites(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  remote_id text,
  started_at timestamptz,
  last_progress_at timestamptz,
  completed integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'running', 'done', 'abandoned')),
  PRIMARY KEY (site_id, seq)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_url_pages (
  id serial PRIMARY KEY,
  org_id integer NOT NULL,
  site_id integer NOT NULL,
  url text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scraping', 'scraped', 'ingested', 'failed', 'skipped', 'over_cap')),
  source_id integer REFERENCES kb_sources(id) ON DELETE SET NULL,
  title text,
  markdown text COMPRESSION lz4,
  content_hash text,
  simhash bigint,
  chunk_count integer NOT NULL DEFAULT 0,
  scrape_attempts integer NOT NULL DEFAULT 0,
  lifetime_scrape_attempts integer NOT NULL DEFAULT 0,
  ingest_attempts integer NOT NULL DEFAULT 0,
  last_error text,
  batch_seq integer,
  discovered_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  scraped_at timestamptz,
  ingested_at timestamptz,
  FOREIGN KEY (site_id, org_id) REFERENCES kb_url_sites(id, org_id) ON DELETE CASCADE,
  UNIQUE (site_id, url)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_url_pages_site_status ON kb_url_pages (site_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_url_pages_source ON kb_url_pages (source_id) WHERE source_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE kb_sync_jobs
  ADD COLUMN IF NOT EXISTS site_id integer,
  ADD COLUMN IF NOT EXISTS site_host text,
  ADD COLUMN IF NOT EXISTS cancel_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS stalls integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS idle_slices integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS queued_at timestamptz;
--> statement-breakpoint
UPDATE kb_sync_jobs SET queued_at = created_at::timestamptz WHERE queued_at IS NULL;
--> statement-breakpoint
ALTER TABLE kb_sync_jobs
  ALTER COLUMN queued_at SET DEFAULT now(),
  ALTER COLUMN queued_at SET NOT NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'kb_sync_jobs'::regclass AND conname = 'kb_sync_jobs_url_site_fk'
  ) THEN
    ALTER TABLE kb_sync_jobs ADD CONSTRAINT kb_sync_jobs_url_site_fk
      FOREIGN KEY (site_id, org_id, site_host) REFERENCES kb_url_sites(id, org_id, host) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conrelid = 'kb_sync_jobs'::regclass AND conname = 'kb_sync_jobs_site_identity'
  ) THEN
    ALTER TABLE kb_sync_jobs ADD CONSTRAINT kb_sync_jobs_site_identity CHECK (
      (kind = 'url_site' AND site_id IS NOT NULL AND site_host IS NOT NULL AND repo_id IS NULL)
      OR (kind <> 'url_site' AND site_id IS NULL AND site_host IS NULL)
    );
  END IF;
END;
$$;
--> statement-breakpoint
DROP INDEX IF EXISTS kb_sync_jobs_one_active;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS kb_sync_jobs_one_active
  ON kb_sync_jobs (org_id, kind, COALESCE(repo_id, 0), COALESCE(site_id, 0))
  WHERE status IN ('queued', 'running');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS kb_sync_jobs_one_running_site_per_org
  ON kb_sync_jobs (org_id) WHERE kind = 'url_site' AND status = 'running';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS kb_sync_jobs_one_running_site_per_host
  ON kb_sync_jobs (site_host) WHERE kind = 'url_site' AND status = 'running';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_sync_jobs_site ON kb_sync_jobs (site_id) WHERE site_id IS NOT NULL;
--> statement-breakpoint
-- Wake the queue when a running site job frees its slot.
CREATE OR REPLACE FUNCTION notify_kb_site_slot_released() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.kind = 'url_site' AND OLD.status = 'running' AND
    (TG_OP = 'DELETE' OR NEW.status <> 'running') THEN
    PERFORM pg_notify('kb_sync_job_queued', OLD.id::text);
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_kb_sync_jobs_site_slot_released ON kb_sync_jobs;
--> statement-breakpoint
CREATE TRIGGER trg_kb_sync_jobs_site_slot_released
  AFTER UPDATE OF status OR DELETE ON kb_sync_jobs FOR EACH ROW
  EXECUTE FUNCTION notify_kb_site_slot_released();
