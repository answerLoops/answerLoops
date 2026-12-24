-- Building this index reads every stored article, so on a very large knowledge
-- base it can run past the runner's default 10 minute limit on a statement.
-- This file raises the limit to two hours for its own transaction only.
SET LOCAL statement_timeout = '2h';
--> statement-breakpoint
-- Duplicate checks look up knowledge base articles by their normalised answer
-- (whitespace collapsed and trimmed) within one organisation. This index lets
-- that lookup go straight to the matching rows instead of scanning every
-- article the organisation has.
CREATE INDEX IF NOT EXISTS idx_kb_articles_org_answer_hash ON kb_articles (org_id, md5(btrim(regexp_replace(answer, '\s+', ' ', 'g'))));
