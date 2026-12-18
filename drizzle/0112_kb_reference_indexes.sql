-- Building this index reads every stored article, so on a very large knowledge
-- base it can run past the runner's default 10 minute limit on a statement.
-- This file raises the limit to two hours for its own transaction only.
SET LOCAL statement_timeout = '2h';
--> statement-breakpoint
-- Index the two article references that bulk deletes follow. Deleting an
-- article nulls its references from other articles (superseded_by_article_id)
-- and from review items (article_id); without an index each deleted article
-- scans the whole referencing table. Partial, because most rows hold no
-- reference.
CREATE INDEX IF NOT EXISTS idx_kb_articles_superseded_by ON kb_articles (superseded_by_article_id) WHERE superseded_by_article_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_review_items_article ON kb_review_items (article_id) WHERE article_id IS NOT NULL;
