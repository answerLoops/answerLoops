import { getTableColumns } from 'drizzle-orm'
import { kbArticles } from '@/lib/db/schema'

const EMBEDDING_COLUMNS = ['embedding', 'embedding_vec', 'embedding_next', 'embedding_vec_next']

/**
 * The kb_articles columns an article read or write returns, in the order the
 * driver yields them. Embeddings are left out, so fake rows built from this
 * list line up with the real projection.
 */
export const articleColumns = Object.values(getTableColumns(kbArticles)).filter(
  (col) => !EMBEDDING_COLUMNS.includes(col.name)
)
