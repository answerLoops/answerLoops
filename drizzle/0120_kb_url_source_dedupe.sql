-- This file reads every URL source and the articles on the duplicated ones, so
-- on a very large knowledge base it can run past the runner's default 10 minute
-- limit on a statement. It raises the limit to two hours for its own transaction
-- only. It also holds locks that stop article and source writes (the lock waits
-- below are retried by the runner), so it is meant to run before the new version
-- starts, as the pre-deploy command.
SET LOCAL statement_timeout = '2h';
--> statement-breakpoint
-- Keep the article count and source membership stable while consolidating sources.
LOCK TABLE kb_org_article_counts IN EXCLUSIVE MODE;
--> statement-breakpoint
LOCK TABLE kb_sources, kb_articles IN SHARE ROW EXCLUSIVE MODE;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_sources_dedupe_0120 (LIKE kb_sources);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS kb_articles_dedupe_0120 (LIKE kb_articles);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_sources_dedupe_0120_org ON kb_sources_dedupe_0120 (org_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_kb_articles_dedupe_0120_org ON kb_articles_dedupe_0120 (org_id);
--> statement-breakpoint
CREATE TEMP TABLE url_source_duplicates ON COMMIT DROP AS
SELECT id AS old_id, keep_id, org_id
FROM (
  SELECT id, org_id, min(id) OVER (PARTITION BY org_id, filename) AS keep_id
  FROM kb_sources WHERE file_type = 'url'
) sources
WHERE id <> keep_id;
--> statement-breakpoint
-- A source that disagrees with the surviving one on whether it is published
-- takes the survivor's setting for its articles, so the combined source does not
-- hold articles that contradict it. Only sources that disagree are touched, and
-- an article unpublished on its own inside an agreeing source keeps its state.
UPDATE kb_articles a SET published = survivor.published
FROM url_source_duplicates m
JOIN kb_sources removed ON removed.id = m.old_id
JOIN kb_sources survivor ON survivor.id = m.keep_id
WHERE a.source_id = m.old_id AND a.org_id = m.org_id AND removed.published <> survivor.published;
--> statement-breakpoint
-- Consider only articles on sources being combined, including their survivors.
CREATE TEMP TABLE url_article_duplicates ON COMMIT DROP AS
WITH merged_sources AS (
  SELECT old_id AS source_id, keep_id, org_id FROM url_source_duplicates
  UNION
  SELECT keep_id AS source_id, keep_id, org_id FROM url_source_duplicates
),
candidates AS (
  SELECT a.id, a.org_id, a.question, a.answer, a.published, a.review_state,
    a.superseded_by_article_id, a.superseded_by_url, s.keep_id,
    coalesce(e.was_edited, false) AS was_edited, coalesce(e.event_count, 0) AS event_count
  FROM kb_articles a
  JOIN merged_sources s ON s.source_id = a.source_id AND s.org_id = a.org_id
  LEFT JOIN LATERAL (
    SELECT bool_or(type = 'edited') AS was_edited, count(*) AS event_count
    FROM kb_article_events WHERE article_id = a.id
  ) e ON true
)
SELECT id AS old_id, keep_article_id AS keep_id, org_id
FROM (
  SELECT id, org_id, first_value(id) OVER (
    PARTITION BY keep_id, question, answer, published, review_state, superseded_by_article_id, superseded_by_url
    ORDER BY was_edited DESC, event_count DESC, id
  ) AS keep_article_id
  FROM candidates
) ranked
WHERE id <> keep_article_id;
--> statement-breakpoint
INSERT INTO kb_sources_dedupe_0120 SELECT s.*
FROM kb_sources s JOIN url_source_duplicates m ON m.old_id = s.id;
--> statement-breakpoint
INSERT INTO kb_articles_dedupe_0120 SELECT a.*
FROM kb_articles a JOIN url_article_duplicates m ON m.old_id = a.id;
--> statement-breakpoint
UPDATE kb_articles a SET source_id = m.keep_id
FROM url_source_duplicates m WHERE a.source_id = m.old_id AND a.org_id = m.org_id;
--> statement-breakpoint
UPDATE kb_article_events e SET article_id = m.keep_id
FROM url_article_duplicates m WHERE e.article_id = m.old_id AND e.org_id = m.org_id;
--> statement-breakpoint
-- Keep reference IDs and any findings attached to them. If one answer cited
-- several copies, only one reference can link to the survivor. The other
-- references retain their original rank, score, and revision hash.
WITH candidates AS (
  SELECT r.id, m.keep_id,
    row_number() OVER (PARTITION BY r.answer_id, m.keep_id ORDER BY r.rank, r.id) AS position,
    EXISTS (
      SELECT 1 FROM kb_answer_references kept WHERE kept.answer_id = r.answer_id AND kept.article_id = m.keep_id
    ) AS already_linked
  FROM kb_answer_references r
  JOIN url_article_duplicates m ON m.old_id = r.article_id
  JOIN kb_answers a ON a.id = r.answer_id AND a.org_id = m.org_id
)
UPDATE kb_answer_references r
SET article_id = CASE WHEN c.position = 1 AND NOT c.already_linked THEN c.keep_id ELSE NULL END
FROM candidates c WHERE r.id = c.id;
--> statement-breakpoint
INSERT INTO kb_article_usage (article_id, org_id, day, answers)
SELECT m.keep_id, m.org_id, u.day, sum(u.answers)::integer
FROM kb_article_usage u
JOIN url_article_duplicates m ON m.old_id = u.article_id AND m.org_id = u.org_id
GROUP BY m.keep_id, m.org_id, u.day
ON CONFLICT (article_id, day) DO UPDATE SET answers = kb_article_usage.answers + EXCLUDED.answers;
--> statement-breakpoint
UPDATE kb_review_items r SET article_id = m.keep_id
FROM url_article_duplicates m WHERE r.article_id = m.old_id AND r.org_id = m.org_id;
--> statement-breakpoint
UPDATE kb_articles a SET superseded_by_article_id = m.keep_id
FROM url_article_duplicates m
WHERE a.superseded_by_article_id = m.old_id AND a.org_id = m.org_id;
--> statement-breakpoint
DELETE FROM kb_articles a USING url_article_duplicates m WHERE a.id = m.old_id AND a.org_id = m.org_id;
--> statement-breakpoint
UPDATE kb_sources s SET chunk_count = (
  SELECT count(*)::integer FROM kb_articles a WHERE a.source_id = s.id AND a.org_id = s.org_id
)
WHERE s.id IN (SELECT keep_id FROM url_source_duplicates);
--> statement-breakpoint
DELETE FROM kb_sources s USING url_source_duplicates m WHERE s.id = m.old_id AND s.org_id = m.org_id;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS kb_sources_url_unique ON kb_sources (org_id, filename) WHERE file_type = 'url';
