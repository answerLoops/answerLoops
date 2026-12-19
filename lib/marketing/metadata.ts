import type { Metadata } from 'next'

/** Use each page's topic for search results and shared links. */
export function publicPageMetadata({
  title,
  description,
  path,
  canonicalUrl,
  article,
}: {
  title: string
  description: string
  path: string
  /**
   * Overrides the default self-canonical (`path`) when this content's
   * canonical version lives elsewhere — a post syndicated from (or to)
   * another site, or two of our own posts covering the same ground where
   * one should defer to the other. Absolute URL. Google treats a page
   * without a matching canonical as a duplicate-content signal, which can
   * suppress it from search entirely, so this is opt-in per page rather
   * than a blanket default.
   */
  canonicalUrl?: string
  /**
   * Marks the page as an article for link previews and search: Open Graph
   * type `article` with its dates, author, section and tags. Only blog
   * posts pass this; every other public page stays a `website`.
   */
  article?: {
    publishedTime: string
    modifiedTime?: string
    authors: string[]
    section?: string
    tags?: string[]
  }
}): Metadata {
  return {
    title,
    description,
    alternates: { canonical: canonicalUrl ?? path },
    openGraph: {
      siteName: 'answerLoops',
      title,
      description,
      url: path,
      ...(article
        ? {
            type: 'article' as const,
            publishedTime: article.publishedTime,
            modifiedTime: article.modifiedTime ?? article.publishedTime,
            authors: article.authors,
            ...(article.section ? { section: article.section } : {}),
            ...(article.tags?.length ? { tags: article.tags } : {}),
          }
        : { type: 'website' as const }),
    },
    twitter: { card: 'summary_large_image', title, description },
  }
}
