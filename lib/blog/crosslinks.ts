import { docsSource } from '@/lib/docs/source'
import { getBlogPost, getBlogPosts } from './posts'

/**
 * Prominent cross-links between the blog and the docs, both driven by one
 * list: each post's `docs` frontmatter. A post links to the docs pages it
 * names, and each docs page links back to every post that names it, so the
 * two directions can never disagree and a docs page needs no edit when a new
 * post about it ships.
 */

export interface DocsLink {
  url: string
  title: string
  description?: string
}

export interface PostLink {
  url: string
  title: string
  subtitle: string
}

function docsSlugs(path: string): string[] {
  return path.replace(/^\/docs\/?/, '').split('/').filter(Boolean)
}

/** The docs pages a post points at, in frontmatter order, skipping any that no longer exist. */
export function getDocsForPost(slug: string): DocsLink[] {
  const post = getBlogPost(slug)
  if (!post) return []
  return (post.data.docs ?? []).flatMap((path) => {
    const page = docsSource.getPage(docsSlugs(path))
    return page ? [{ url: page.url, title: page.data.title, description: page.data.description }] : []
  })
}

/**
 * Posts that name the docs page at `url`, newest first. `primary` holds the
 * posts whose first-listed page is this one: the walkthrough for exactly what
 * the page covers, shown in a box at the top of the docs page. `all` holds
 * every post that names the page, listed at its end.
 */
export function getPostsForDocsPage(url: string): { primary: PostLink[]; all: PostLink[] } {
  const primary: PostLink[] = []
  const all: PostLink[] = []
  for (const post of getBlogPosts()) {
    const docs = post.data.docs ?? []
    const index = docs.indexOf(url)
    if (index === -1) continue
    const link = { url: `/blog/${post.slugs[0]}`, title: post.data.title, subtitle: post.data.subtitle }
    all.push(link)
    if (index === 0) primary.push(link)
  }
  return { primary, all }
}
