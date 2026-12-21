import { sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { NoAIProviderConfiguredError } from '@/lib/ai/models'
import { articleHeadroom, assertEmbeddingModelPinned, createArticlesFromSourceWithinCap } from '@/lib/db/queries/kb-article-cap'
import { countAnswerHashInOrg, findExactDuplicates } from '@/lib/db/queries/kb-duplicates'
import { forgetArticleReviewStateCounts } from '@/lib/db/queries/kb-list-counts-cache'
import { insertUrlSource, setSourceChunkCount } from '@/lib/db/queries/kb-sources'
import { assertKbSyncJobOwned } from '@/lib/db/queries/kb-sync-jobs'
import type { KbUrlSite } from '@/lib/db/queries/kb-url-sites'
import { embedInBatches, EmbeddingModelChangedError } from '@/lib/ingest/embed-batch'
import {
  BOILERPLATE_MIN_COPIES,
  hamming,
  looksLikeInstructions,
  MAX_CHARS_PER_PAGE,
  MAX_CHUNKS_PER_PAGE,
  NEAR_COPY_MAX_DISTANCE,
  simhash64,
  stripOffSiteLinks,
} from '@/lib/ingest/site/content-checks'
import { chunkMarkdown } from '@/lib/ingest/url'
import { KbSyncLeaseLostError } from '@/lib/kb-sync/errors'
import { articleCapForOrg } from '@/lib/kb/limits'
import { MAX_SCRAPE_ATTEMPTS } from '@/lib/kb/site-limits'
import { contentHash } from '@/lib/kb/revision'
import { logger } from '@/lib/logger'

const MOD = 'ingest/site/ingest'
const PAGES_PER_ROUND = 20
const MAX_INGEST_ATTEMPTS = 3
const BREAKER_FAILURES = 3

const COPY_NOTE = 'Looks like a copy of another page'
const LONG_PAGE_NOTE = 'Only part of this page was imported because it is very long'
const NO_CONTENT_NOTE = 'This page has no content to import'
const GENERIC_FAILURE = 'This page could not be imported'

type Job = { id: number; attempt: number; org_id: number }
type Chunk = { question: string; heading?: string; answer: string; heldForReview: boolean }
type Claimed = { id: number; url: string; title: string | null; markdown: string; ingest_attempts: number }
type Prepared = { page: Claimed; chunks: Chunk[]; hash: bigint; note: string | null; sizeBytes: number }

export type IngestResult = {
  ingested: number
  failed: number
  skipped: number
  overCap: boolean
  /** True when the embedding provider kept failing; the pages stay waiting and the caller should back off. */
  embeddingDown: boolean
  /** True when the workspace's embedding model changed; the pages stay waiting and are embedded again. */
  modelChanged: boolean
}

class OverCapRollback extends Error {}

const rowsOf = <T>(result: unknown) => result as T[]

/** Give back the attempt a claimed page used when it was left waiting for a later slice. */
async function releasePages(site: KbUrlSite, ids: number[]): Promise<void> {
  if (ids.length === 0) return
  await getDb().execute(sql`
    UPDATE kb_url_pages SET ingest_attempts = GREATEST(0, ingest_attempts - 1)
    WHERE org_id = ${site.orgId} AND site_id = ${site.id} AND status = 'scraped' AND id = ANY(${sql.param(ids)}::int[])
  `)
}

async function finishPage(
  site: KbUrlSite,
  id: number,
  status: 'ingested' | 'skipped' | 'failed' | 'over_cap',
  note: string | null,
  extra: { sourceId?: number | null; chunkCount?: number; simhash?: bigint | null } = {},
): Promise<void> {
  await getDb().execute(sql`
    UPDATE kb_url_pages SET
      status = ${status}, last_error = ${note}, markdown = NULL,
      scrape_attempts = CASE WHEN ${status} = 'failed' THEN GREATEST(scrape_attempts, ${MAX_SCRAPE_ATTEMPTS}) ELSE scrape_attempts END,
      source_id = COALESCE(${extra.sourceId ?? null}::int, source_id), chunk_count = COALESCE(${extra.chunkCount ?? null}::int, chunk_count), simhash = ${extra.simhash === undefined ? null : extra.simhash?.toString() ?? null}::bigint,
      ingested_at = ${status === 'ingested' ? sql`now()` : sql`ingested_at`}
    WHERE id = ${id} AND org_id = ${site.orgId} AND site_id = ${site.id}
  `)
}

async function claimPages(job: Job, site: KbUrlSite): Promise<Claimed[]> {
  return getDb().transaction(async (tx) => {
    await assertKbSyncJobOwned(tx, job.id, job.attempt)
    await tx.execute(sql`
      UPDATE kb_url_pages SET status = 'failed', last_error = ${GENERIC_FAILURE}, markdown = NULL, title = NULL,
        scrape_attempts = GREATEST(scrape_attempts, ${MAX_SCRAPE_ATTEMPTS})
      WHERE org_id = ${site.orgId} AND site_id = ${site.id} AND status = 'scraped' AND ingest_attempts >= ${MAX_INGEST_ATTEMPTS}
    `)
    return rowsOf<Claimed>(await tx.execute(sql`
      UPDATE kb_url_pages SET ingest_attempts = ingest_attempts + 1
      WHERE id IN (
        SELECT id FROM kb_url_pages
        WHERE org_id = ${site.orgId} AND site_id = ${site.id} AND status = 'scraped' AND markdown IS NOT NULL
        ORDER BY id LIMIT ${PAGES_PER_ROUND} FOR UPDATE SKIP LOCKED
      )
      RETURNING id, url, title, markdown, ingest_attempts
    `))
  })
}

/** Sections worth storing from one page: cleaned, deduplicated, limited, and marked when held for review. */
async function prepareChunks(orgId: number, site: KbUrlSite, page: Claimed): Promise<{ chunks: Chunk[]; note: string | null }> {
  let markdown = stripOffSiteLinks(page.markdown, site.host)
  let note: string | null = null
  if (markdown.length > MAX_CHARS_PER_PAGE) {
    markdown = markdown.slice(0, MAX_CHARS_PER_PAGE)
    note = LONG_PAGE_NOTE
  }
  let sections = chunkMarkdown(markdown, page.title ?? '')
  if (sections.length > MAX_CHUNKS_PER_PAGE) {
    sections = sections.slice(0, MAX_CHUNKS_PER_PAGE)
    note = LONG_PAGE_NOTE
  }
  const seen = new Set<string>()
  const distinct = sections.filter((section) => {
    const key = contentHash(section.question, section.answer)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (distinct.length === 0) return { chunks: [], note }
  const db = getDb()
  const matches = await findExactDuplicates(db, orgId, distinct.map((c) => ({ question: c.question, answer: c.answer, sectionHeading: c.heading })))
  const fresh = distinct.filter((_, i) => matches[i] == null)
  const copies = fresh.length > 0 ? await countAnswerHashInOrg(db, orgId, fresh.map((c) => c.answer)) : []
  const kept = fresh.filter((_, i) => (copies[i] ?? 0) < BOILERPLATE_MIN_COPIES)
  return {
    chunks: kept.map((c) => ({ ...c, heldForReview: looksLikeInstructions(`${c.question}\n${c.answer}`) })),
    note,
  }
}

type Embedded = { embeddings: number[][]; model: string }

/**
 * Save one page in one transaction: either its source and all its articles
 * are stored and the page is marked ingested, or nothing is written.
 */
async function savePage(job: Job, site: KbUrlSite, prepared: Prepared, embedded: Embedded, cap: number): Promise<'ingested' | 'over_cap'> {
  const { page, chunks } = prepared
  try {
    const created = await getDb().transaction(async (tx) => {
      await assertKbSyncJobOwned(tx, job.id, job.attempt)
      await assertEmbeddingModelPinned(tx, site.orgId, embedded.model)
      const source = await insertUrlSource(tx, { orgId: site.orgId, filename: page.url, sizeBytes: prepared.sizeBytes })
      if (!source.created) {
        // The page was already imported on its own: keep that source and write nothing new.
        await tx.execute(sql`
          UPDATE kb_url_pages SET status = 'ingested', source_id = ${source.id}, chunk_count = 0, simhash = ${prepared.hash.toString()}::bigint,
            markdown = NULL, last_error = ${prepared.note}, ingested_at = now()
          WHERE id = ${page.id} AND org_id = ${site.orgId} AND site_id = ${site.id}
        `)
        return 0
      }
      const result = await createArticlesFromSourceWithinCap(
        tx,
        chunks.map((c, i) => ({
          question: c.question,
          answer: c.answer,
          sectionHeading: c.heading,
          embedding: embedded.embeddings[i],
          model: embedded.model,
          heldForReview: c.heldForReview,
        })),
        site.orgId,
        source.id,
        cap,
      )
      if ('overCap' in result) throw new OverCapRollback()
      let sourceId: number | null = source.id
      if (result.created === 0) {
        // Every section turned out to be a copy: leave no source behind.
        await tx.execute(sql`DELETE FROM kb_sources WHERE id = ${source.id} AND org_id = ${site.orgId}`)
        sourceId = null
      } else {
        await setSourceChunkCount(tx, source.id, result.created)
      }
      await tx.execute(sql`
        UPDATE kb_url_pages SET status = 'ingested', source_id = ${sourceId}, chunk_count = ${result.created}, simhash = ${prepared.hash.toString()}::bigint,
          markdown = NULL, last_error = ${prepared.note}, ingested_at = now()
        WHERE id = ${page.id} AND org_id = ${site.orgId} AND site_id = ${site.id}
      `)
      return result.created
    })
    if (created > 0) forgetArticleReviewStateCounts(site.orgId)
    return 'ingested'
  } catch (err) {
    if (err instanceof OverCapRollback) return 'over_cap'
    throw err
  }
}

/** Pages that will never be stored because the workspace is full. */
async function markRemainingOverCap(site: KbUrlSite): Promise<void> {
  await getDb().execute(sql`
    UPDATE kb_url_pages SET status = 'over_cap', markdown = NULL, title = NULL, last_error = NULL
    WHERE org_id = ${site.orgId} AND site_id = ${site.id} AND status = 'scraped'
  `)
}

/**
 * Turn scraped pages into articles until none are left, `deadline` (a
 * timestamp in ms) passes, or `shouldStop` says to stop between rounds. Pages
 * are embedded together in as few provider calls as the limits allow, then
 * saved one page per transaction, so a page is stored whole or not at all.
 */
export async function ingestScrapedPages(
  job: Job,
  site: KbUrlSite,
  deadline: number,
  opts: { shouldStop?: () => Promise<boolean> } = {},
): Promise<IngestResult> {
  const result: IngestResult = { ingested: 0, failed: 0, skipped: 0, overCap: false, embeddingDown: false, modelChanged: false }
  const known: bigint[] = rowsOf<{ simhash: string }>(await getDb().execute(sql`
    SELECT simhash FROM kb_url_pages
    WHERE org_id = ${site.orgId} AND site_id = ${site.id} AND status = 'ingested' AND simhash IS NOT NULL
  `)).map((row) => BigInt(row.simhash))
  let consecutiveFailures = 0
  let succeeded = 0

  while (Date.now() < deadline) {
    if (await opts.shouldStop?.()) break
    const claimed = await claimPages(job, site)
    if (claimed.length === 0) break
    const waiting = new Set(claimed.map((p) => p.id))
    const settle = (id: number) => waiting.delete(id)

    try {
      const cap = await articleCapForOrg(site.orgId)
      let headroom = await articleHeadroom(getDb(), site.orgId, cap)
      if (headroom === 0) {
        await markRemainingOverCap(site)
        result.overCap = true
        return result
      }

      const prepared: Prepared[] = []
      for (const page of claimed) {
        const hash = simhash64(page.markdown)
        if (known.some((other) => hamming(hash, other) <= NEAR_COPY_MAX_DISTANCE)) {
          await finishPage(site, page.id, 'skipped', COPY_NOTE)
          settle(page.id)
          result.skipped++
          continue
        }
        const { chunks, note } = await prepareChunks(site.orgId, site, page)
        if (chunks.length === 0) {
          const hadSections = chunkMarkdown(page.markdown, page.title ?? '').length > 0
          if (hadSections) {
            // Everything on the page is already stored: nothing to add, and no source is kept.
            await finishPage(site, page.id, 'ingested', note, { simhash: hash })
            known.push(hash)
            result.ingested++
          } else {
            await finishPage(site, page.id, 'skipped', NO_CONTENT_NOTE)
            result.skipped++
          }
          settle(page.id)
          continue
        }
        if (chunks.length > headroom) {
          await finishPage(site, page.id, 'over_cap', null)
          settle(page.id)
          await markRemainingOverCap(site)
          result.overCap = true
          // Pages ahead of this one in the round are still saved below.
          break
        }
        headroom -= chunks.length
        prepared.push({ page, chunks, hash, note, sizeBytes: page.markdown.length })
      }

      const embeddedByPage = new Map<number, Embedded>()
      const failedPages = new Set<number>()
      if (prepared.length > 0) {
        const texts = prepared.flatMap((p) => p.chunks.map((c) => `${c.question}\n\n${c.answer}`))
        try {
          const all = await embedInBatches(texts, site.orgId)
          let at = 0
          for (const p of prepared) {
            embeddedByPage.set(p.page.id, { embeddings: all.embeddings.slice(at, at + p.chunks.length), model: all.model })
            at += p.chunks.length
          }
        } catch (err) {
          if (err instanceof NoAIProviderConfiguredError) throw err
          // Retry page by page so one page cannot fail the others.
          for (const p of prepared) {
            try {
              embeddedByPage.set(p.page.id, await embedInBatches(p.chunks.map((c) => `${c.question}\n\n${c.answer}`), site.orgId))
              consecutiveFailures = 0
            } catch (pageErr) {
              if (pageErr instanceof NoAIProviderConfiguredError) throw pageErr
              logger.warn('page embedding failed', { module: MOD, siteId: site.id, pageId: p.page.id })
              consecutiveFailures++
              failedPages.add(p.page.id)
              if (consecutiveFailures >= BREAKER_FAILURES && embeddedByPage.size === 0 && succeeded === 0) {
                result.embeddingDown = true
                return result
              }
            }
          }
        }
      }

      for (const p of prepared) {
        if (failedPages.has(p.page.id)) {
          // With some pages embedding fine the page itself is the problem; otherwise it waits for another try.
          if (embeddedByPage.size > 0 || succeeded > 0 || p.page.ingest_attempts >= MAX_INGEST_ATTEMPTS) {
            await finishPage(site, p.page.id, 'failed', GENERIC_FAILURE)
            settle(p.page.id)
            result.failed++
          }
          continue
        }
        const embedded = embeddedByPage.get(p.page.id)!
        try {
          const outcome = await savePage(job, site, p, embedded, cap)
          settle(p.page.id)
          if (outcome === 'over_cap') {
            await finishPage(site, p.page.id, 'over_cap', null)
            await markRemainingOverCap(site)
            result.overCap = true
            return result
          }
          known.push(p.hash)
          result.ingested++
          succeeded++
          consecutiveFailures = 0
        } catch (err) {
          if (err instanceof EmbeddingModelChangedError) {
            result.modelChanged = true
            return result
          }
          throw err
        }
      }
      if (result.overCap) return result
      if (failedPages.size > 0 && embeddedByPage.size === 0 && succeeded === 0) {
        result.embeddingDown = true
        return result
      }
    } catch (err) {
      if (err instanceof NoAIProviderConfiguredError || err instanceof KbSyncLeaseLostError) throw err
      logger.error('site page ingest failed', { module: MOD, siteId: site.id })
      for (const id of [...waiting]) {
        await finishPage(site, id, 'failed', GENERIC_FAILURE)
        settle(id)
        result.failed++
      }
    } finally {
      await releasePages(site, [...waiting])
    }
  }
  return result
}
