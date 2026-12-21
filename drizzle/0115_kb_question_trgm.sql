-- Building this index reads every stored article, so on a very large knowledge
-- base it can run past the runner's default 10 minute limit on a statement.
-- This file raises the limit to two hours for its own transaction only.
SET LOCAL statement_timeout = '2h';
--> statement-breakpoint
-- Adds a trigram index on article titles so title searches that match part of
-- a title use an index instead of scanning every article.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_articles_question_trgm ON kb_articles USING gin (question gin_trgm_ops);
