-- A running count of articles per workspace, so reading the total is one
-- primary-key lookup instead of counting every article. Statement-level
-- triggers keep it in step: each insert or delete statement adjusts the count
-- once per workspace it touched, however many rows it moved. The counts are
-- seeded from the existing articles at the end, in the same transaction.
CREATE TABLE IF NOT EXISTS kb_org_article_counts (
  org_id integer PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
  n integer NOT NULL
);
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kb_org_article_counts_on_insert() RETURNS trigger AS $$
BEGIN
  INSERT INTO kb_org_article_counts (org_id, n)
  SELECT org_id, count(*)::int FROM new_rows GROUP BY org_id
  ON CONFLICT (org_id) DO UPDATE SET n = kb_org_article_counts.n + EXCLUDED.n;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION kb_org_article_counts_on_delete() RETURNS trigger AS $$
BEGIN
  UPDATE kb_org_article_counts c
  SET n = GREATEST(c.n - d.removed, 0)
  FROM (SELECT org_id, count(*)::int AS removed FROM old_rows GROUP BY org_id) d
  WHERE c.org_id = d.org_id;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_kb_org_article_counts_insert ON kb_articles;
--> statement-breakpoint
CREATE TRIGGER trg_kb_org_article_counts_insert
  AFTER INSERT ON kb_articles
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION kb_org_article_counts_on_insert();
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_kb_org_article_counts_delete ON kb_articles;
--> statement-breakpoint
CREATE TRIGGER trg_kb_org_article_counts_delete
  AFTER DELETE ON kb_articles
  REFERENCING OLD TABLE AS old_rows
  FOR EACH STATEMENT EXECUTE FUNCTION kb_org_article_counts_on_delete();
--> statement-breakpoint
INSERT INTO kb_org_article_counts (org_id, n)
SELECT org_id, count(*)::int FROM kb_articles GROUP BY org_id
ON CONFLICT (org_id) DO UPDATE SET n = EXCLUDED.n;
