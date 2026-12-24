-- The article list's sort index on kb_articles.sort_at, the column 0114 adds.
-- It is in a file of its own so the build holds only the lock an index build
-- takes: the version still serving can read articles during it, but cannot add,
-- edit or delete them. 0114's column and trigger changes, which lock reads as
-- well, commit before this starts.
--
-- Building the index reads and sorts every stored article, so on a very large
-- knowledge base it can run past the runner's default 10 minute limit on a
-- statement. This file raises the limit to two hours for its own transaction
-- only.
SET LOCAL statement_timeout = '2h';
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_kb_articles_org_sort
  ON kb_articles (org_id, (COALESCE(sort_at, '1970-01-01T00:00:00Z'::timestamptz)) DESC, id DESC);
