-- Adds a second knowledge-base search index that stores each article's
-- embedding at half precision. It takes roughly half the space of the
-- full-precision index and gives matching search results. The existing
-- full-precision index stays in place for now.
--
-- Building the index reads every stored article, so on a very large knowledge
-- base it can run past the runner's default 10 minute limit on a statement.
-- This file raises the limit to two hours for its own transaction only.
SET LOCAL statement_timeout = '2h';
--> statement-breakpoint

-- Filtered knowledge-base searches need pgvector 0.8 or newer. A database upgraded
-- from an older image can have newer binaries but an older extension version
-- in its catalog, so bring the extension up to date first, and stop with a
-- clear message if it is still older. A lock wait that runs out or a deadlock
-- is raised unchanged, so the runner tries the file again.
DO $$
DECLARE
  current_version text;
BEGIN
  SELECT extversion INTO current_version FROM pg_extension WHERE extname = 'vector';
  IF current_version IS NOT NULL
     AND string_to_array(current_version, '.')::int[] < ARRAY[0, 8] THEN
    BEGIN
      ALTER EXTENSION vector UPDATE;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      RAISE;
    WHEN OTHERS THEN
      RAISE EXCEPTION 'answerLoops needs pgvector 0.8 or newer; this database has the vector extension at version % and updating it failed (%). Install pgvector 0.8 or newer and run ALTER EXTENSION vector UPDATE as a database owner or superuser. See the self-hosting prerequisites page: /docs/self-hosting/prerequisites', current_version, SQLERRM;
    END;
    SELECT extversion INTO current_version FROM pg_extension WHERE extname = 'vector';
    IF string_to_array(current_version, '.')::int[] < ARRAY[0, 8] THEN
      RAISE EXCEPTION 'answerLoops needs pgvector 0.8 or newer; this database has the vector extension at version % and the installed pgvector files are older than 0.8. Install pgvector 0.8 or newer and run ALTER EXTENSION vector UPDATE. See the self-hosting prerequisites page: /docs/self-hosting/prerequisites', current_version;
    END IF;
  END IF;
END
$$;
--> statement-breakpoint

-- Build in one process so the index can use maintenance_work_mem on hosts
-- whose shared memory is smaller than the configured build memory.
SET LOCAL max_parallel_maintenance_workers = 0;
--> statement-breakpoint

CREATE INDEX IF NOT EXISTS idx_kb_articles_embedding_hv ON kb_articles USING hnsw ((embedding_vec::halfvec(1536)) halfvec_cosine_ops) WITH (m = 16, ef_construction = 64);
