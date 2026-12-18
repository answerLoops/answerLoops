CREATE TABLE IF NOT EXISTS kb_scrape_usage (
  org_id integer NOT NULL CHECK (org_id >= 0),
  day date NOT NULL,
  pages integer NOT NULL DEFAULT 0 CHECK (pages >= 0),
  PRIMARY KEY (org_id, day)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_site_import_log (
  id serial PRIMARY KEY,
  org_id integer NOT NULL,
  site_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('import', 'retry')),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_site_import_log_site
  ON kb_site_import_log (org_id, site_key, kind, created_at);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_install (
  id integer PRIMARY KEY CHECK (id = 1),
  install_id uuid NOT NULL
);
--> statement-breakpoint
INSERT INTO kb_install (id, install_id) VALUES (1, gen_random_uuid()) ON CONFLICT (id) DO NOTHING;
