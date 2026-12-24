-- A real timestamp copy of kb_articles.updated_at (which is stored as text), so
-- the article list can sort and page on an index. A trigger keeps it in step
-- with every insert and every change to updated_at. Existing rows stay NULL and
-- sort as the oldest until the bot's background backfill reaches them; the list
-- index treats NULL as 1970-01-01.
--
-- Adding the column and the trigger locks kb_articles against reads as well as
-- writes, but only for a moment: the column is empty and nothing is rewritten.
-- The index on sort_at is built by 0117, in a transaction of its own, so that
-- lock is never held while every article is read and sorted.
ALTER TABLE kb_articles ADD COLUMN IF NOT EXISTS sort_at timestamptz;
--> statement-breakpoint

-- The one rule for an article's sort_at, used by the trigger below and by the
-- bot's backfill: updated_at when it reads as a timestamp, otherwise
-- created_at, otherwise 1970-01-01. It never raises, so one article with an
-- unreadable updated_at can never fail a write to it or stall the backfill,
-- and it never returns NULL, so a row written after this migration never waits
-- for the backfill. STABLE because text without an offset is read in the
-- session time zone.
CREATE OR REPLACE FUNCTION kb_article_sort_at(updated_at text, created_at text) RETURNS timestamptz AS $$
DECLARE
  parsed timestamptz;
BEGIN
  BEGIN
    parsed := updated_at::timestamptz;
  EXCEPTION WHEN OTHERS THEN
    parsed := NULL;
  END;
  IF parsed IS NULL THEN
    BEGIN
      parsed := created_at::timestamptz;
    EXCEPTION WHEN OTHERS THEN
      parsed := NULL;
    END;
  END IF;
  RETURN COALESCE(parsed, '1970-01-01T00:00:00Z'::timestamptz);
END;
$$ LANGUAGE plpgsql STABLE;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION kb_articles_set_sort_at() RETURNS trigger AS $$
BEGIN
  NEW.sort_at := kb_article_sort_at(NEW.updated_at, NEW.created_at);
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint

DROP TRIGGER IF EXISTS trg_kb_articles_sort_at ON kb_articles;
--> statement-breakpoint

CREATE TRIGGER trg_kb_articles_sort_at
  BEFORE INSERT OR UPDATE OF updated_at ON kb_articles
  FOR EACH ROW EXECUTE FUNCTION kb_articles_set_sort_at();
