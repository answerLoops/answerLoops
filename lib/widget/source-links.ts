import { and, eq, inArray } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { kbArticles, kbSources } from '@/lib/db/schema'
import { orgHasFeature } from '@/lib/billing/entitlements-server'
import { logger } from '@/lib/logger'
import {
  SOURCE_LINKS_MAX,
  SOURCE_LINKS_TOOL_NAME,
  SOURCE_LINK_TITLE_MAX_CHARS,
  safeHttpsUrl,
  type SourceLinksData,
} from '@/lib/widget/genui'

/**
 * Source links under widget replies (#668).
 *
 * When the owner switches them on (a Pro-and-above appearance setting), each
 * completed reply that drew on knowledge-base articles shows up to three links
 * to the pages those articles came from, in the order the answer was given
 * them. Only a published, current article imported from a web page has a page
 * to link to: its source keeps the page's https address. Hand-written
 * articles, uploaded files, synced docs and tickets have no public page, so
 * they are left out rather than listed as titles that go nowhere. When nothing
 * qualifies, no row is shown.
 *
 * The links reach the widget as one extra tool call and result at the end of
 * the reply's stream, added on the server. The model never sees it and it does
 * not change the answer; the saved conversation keeps it like any card.
 */

const MOD = 'widget/source-links'

export type SourceLink = SourceLinksData['links'][number]

/** One supplied article with what decides whether it gets a link. */
export interface SourceLinkCandidate {
  id: number
  title: string
  published: number
  reviewState: string
  sourceType: string | null
  sourceName: string | null
}

export async function sourceLinksAvailable(org: { id: number; sourceLinksEnabled: boolean }): Promise<boolean> {
  if (!org.sourceLinksEnabled) return false
  return orgHasFeature(org.id, 'white_label_widget')
}

/** A title shortened to fit the row, on a word boundary when one is close. */
export function shortenTitle(title: string, max = SOURCE_LINK_TITLE_MAX_CHARS): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  if (clean.length <= max) return clean
  const cut = clean.slice(0, max - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > max / 2 ? cut.slice(0, space) : cut).trimEnd()}…`
}

/**
 * The links for these articles, in the order given: only published, current
 * articles from an imported web page with an https address, one link per page
 * (a page imported as several section articles is linked once), at most three.
 */
export function pickSourceLinks(articleIds: readonly number[], candidates: readonly SourceLinkCandidate[]): SourceLink[] {
  const byId = new Map(candidates.map((c) => [c.id, c]))
  const links: SourceLink[] = []
  const seen = new Set<string>()
  for (const id of articleIds) {
    const c = byId.get(id)
    if (!c || c.published !== 1 || c.reviewState === 'superseded' || c.sourceType !== 'url' || !c.sourceName) continue
    const url = safeHttpsUrl(c.sourceName)
    if (!url || seen.has(url)) continue
    const title = shortenTitle(c.title)
    if (!title) continue
    seen.add(url)
    links.push({ title, url })
    if (links.length === SOURCE_LINKS_MAX) break
  }
  return links
}

/**
 * Looks up the supplied articles and picks their links. Org-scoped on both
 * tables. Never throws: a failed lookup means no Sources row, never a broken
 * reply.
 */
export async function findSourceLinks(orgId: number, articleIds: readonly number[]): Promise<SourceLink[]> {
  const ids = [...new Set(articleIds)]
  if (ids.length === 0) return []
  try {
    const rows = await getDb()
      .select({
        id: kbArticles.id,
        title: kbArticles.question,
        published: kbArticles.published,
        reviewState: kbArticles.reviewState,
        sourceType: kbSources.fileType,
        sourceName: kbSources.filename,
      })
      .from(kbArticles)
      .leftJoin(kbSources, and(eq(kbSources.id, kbArticles.sourceId), eq(kbSources.orgId, orgId)))
      .where(and(eq(kbArticles.orgId, orgId), inArray(kbArticles.id, ids)))
    return pickSourceLinks(ids, rows)
  } catch (error) {
    logger.warn('widget source links lookup failed', { module: MOD, orgId, error })
    return []
  }
}

/**
 * Passes the reply's stream through and, just before it finishes, adds the
 * Sources tool call and result when `load` finds any links. CopilotKit stops
 * converting at the `finish` chunk, so anything added has to come before it;
 * a stream that never finishes (it failed) gets nothing added.
 */
export async function* withSourceLinks(
  stream: AsyncIterable<unknown>,
  load: () => Promise<SourceLink[]>,
  newId: () => string = () => crypto.randomUUID()
): AsyncIterable<unknown> {
  let added = false
  for await (const chunk of stream) {
    if (!added && chunk && typeof chunk === 'object' && (chunk as { type?: unknown }).type === 'finish') {
      added = true
      const links = await load()
      if (links.length > 0) {
        const toolCallId = `sources-${newId()}`
        yield { type: 'tool-call', toolCallId, toolName: SOURCE_LINKS_TOOL_NAME, input: {} }
        yield { type: 'tool-result', toolCallId, toolName: SOURCE_LINKS_TOOL_NAME, output: { ok: true, data: { links } } }
      }
    }
    yield chunk
  }
}
