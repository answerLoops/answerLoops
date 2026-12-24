import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8')

// Every raw sql`...` statement in a file (template bodies never contain a backtick).
function statements(src: string): string[] {
  return [...src.matchAll(/sql`([^`]*)`/g)].map((m) => m[1])
}

// The source text of one exported function, from its declaration to the next top-level declaration.
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`)
  expect(start, `${name} is declared`).toBeGreaterThan(-1)
  const rest = src.slice(start + 1)
  const next = rest.search(/\n(?:export )?(?:async )?function |\nexport (?:const|type|class) /)
  return next === -1 ? src.slice(start) : src.slice(start, start + 1 + next)
}

const TENANT_TABLES = /\b(kb_url_pages|kb_url_sites|kb_sources|kb_articles|kb_sync_jobs)\b/

describe('site removal and retry statements stay inside one workspace', () => {
  it('scopes every statement in delete-site.ts that touches a workspace table to org_id', () => {
    const found = statements(read('lib/ingest/site/delete-site.ts')).filter((s) => TENANT_TABLES.test(s))
    expect(found.length).toBeGreaterThanOrEqual(6)
    for (const s of found) expect(s, s).toMatch(/\borg_id\b/)
  })

  it('scopes the delete of articles, sources and the site row to org_id', () => {
    const src = read('lib/ingest/site/delete-site.ts')
    const body = functionBody(src, 'deleteSiteInBatches')
    for (const table of ['kb_articles', 'kb_sources', 'kb_url_sites']) {
      const stmt = statements(body).find((s) => new RegExp(`DELETE FROM ${table}\\b`).test(s))
      expect(stmt, `${table} delete exists`).toBeDefined()
      expect(stmt).toMatch(/org_id = \$\{orgId\}/)
    }
    // The page lookup that picks which sources go is scoped as well.
    for (const s of statements(body).filter((x) => /FROM kb_url_pages/.test(x))) {
      expect(s).toMatch(/site_id = \$\{siteId\} AND org_id = \$\{orgId\}/)
    }
  })

  it('removes only a site that is already marked deleting', () => {
    const body = functionBody(read('lib/ingest/site/delete-site.ts'), 'deleteSiteInBatches')
    expect(body).toMatch(/DELETE FROM kb_url_sites WHERE id = \$\{siteId\} AND org_id = \$\{orgId\} AND status = 'deleting'/)
    expect(body).toContain("site.status !== 'deleting'")
  })

  it('takes the workspace article lock inside each batch transaction', () => {
    const body = functionBody(read('lib/ingest/site/delete-site.ts'), 'deleteSiteInBatches')
    expect(body.match(/lockArticleCounter\(tx, orgId\)/g)?.length).toBe(2)
    expect(body).toContain('LIMIT ${batchSize}')
    expect(read('lib/ingest/site/delete-site.ts')).toContain('DELETE_BATCH_ARTICLES = 1_000')
  })

  it('sets the lock timeout inside the transaction so it cannot leak to the pooled connection', () => {
    const src = read('lib/ingest/site/delete-site.ts')
    expect(src).toMatch(/set_config\('lock_timeout', \$\{timeout\}, true\)/)
  })

  it('scopes findActiveSiteJob to org_id', () => {
    const body = functionBody(read('lib/db/queries/kb-sync-jobs.ts'), 'findActiveSiteJob')
    const [stmt] = statements(body)
    expect(stmt).toMatch(/org_id = \$\{orgId\} AND site_id = \$\{siteId\}/)
  })

  it('scopes discardEmptySite, and each of its sub-checks, to org_id', () => {
    const body = functionBody(read('lib/db/queries/kb-url-sites.ts'), 'discardEmptySite')
    const [stmt] = statements(body)
    expect(stmt).toMatch(/s\.org_id = \$\{orgId\}/)
    expect(stmt).toMatch(/p\.org_id = s\.org_id/)
    expect(stmt).toMatch(/j\.org_id = s\.org_id/)
  })

  it('scopes retryFailedSitePages to org_id and to failed pages under the lifetime attempt cap', () => {
    const body = functionBody(read('lib/db/queries/kb-url-sites.ts'), 'retryFailedSitePages')
    expect(body).toContain('eq(kbUrlPages.orgId, orgId)')
    expect(body).toContain('eq(kbUrlPages.siteId, siteId)')
    expect(body).toContain("eq(kbUrlPages.status, 'failed')")
    expect(body).toContain('MAX_LIFETIME_SCRAPE_ATTEMPTS')
  })
})

describe('the slice runner hands a deleting site to the batch remover', () => {
  const src = read('lib/ingest/site/run-slice.ts')

  it('imports both delete helpers from delete-site', () => {
    expect(src).toMatch(/import \{ deleteSiteInBatches, requestSiteDeletion \} from '@\/lib\/ingest\/site\/delete-site'/)
  })

  it('skips the import-settings gate only for a deleting site', () => {
    expect(src).toContain("if (site.status !== 'deleting' && !readSiteImportBudgets().ok) throw new SiteImportNotConfiguredError()")
  })

  it('removes a site that is already deleting before the import loop starts', () => {
    const removeAt = src.indexOf("if (site.status === 'deleting') return removeSite()")
    const loopAt = src.indexOf('while (true)')
    expect(removeAt).toBeGreaterThan(-1)
    expect(removeAt).toBeLessThan(loopAt)
  })

  it('stops open scrape batches and uses the slice deadline when removing', () => {
    const start = src.indexOf('const removeSite = async')
    const block = src.slice(start, src.indexOf("if (site.status === 'deleting') return removeSite()"))
    expect(block.indexOf('cancelOpenBatches()')).toBeGreaterThan(-1)
    expect(block.indexOf('cancelOpenBatches()')).toBeLessThan(block.indexOf('deleteSiteInBatches('))
    expect(block).toContain('{ deadline: loopDeadline }')
    expect(block).toContain('requeueKbSyncJob(owned.id, owned.attempt')
    expect(block).toContain('madeProgress: removal.articlesDeleted > 0')
  })

  it('re-reads the site on a cancel request so a delete that arrived mid-import is honoured', () => {
    const cancelAt = src.indexOf('if (await isKbSyncCancelRequested(owned.id)) {')
    expect(cancelAt).toBeGreaterThan(-1)
    const block = src.slice(cancelAt, cancelAt + 400)
    expect(block).toContain('getSiteForOrg(site.orgId, site.id)')
    expect(block).toContain("current?.status === 'deleting'")
    expect(block).toContain('return removeSite()')
  })

  it('queues a fresh delete after recording the end of a job when the site was marked deleting meanwhile', () => {
    const finishAt = src.indexOf('finishKbSyncJob(owned.id, owned.attempt')
    const requestAt = src.indexOf('requestSiteDeletion(site!.orgId, site!.id)')
    expect(finishAt).toBeGreaterThan(-1)
    expect(requestAt).toBeGreaterThan(finishAt)
    expect(src.slice(finishAt, requestAt)).toContain("status === 'deleting'")
  })
})

describe('the single-page importer after the site importer was removed', () => {
  const src = read('lib/ingest/url.ts')

  it('no longer defines or exports the in-request site importer', () => {
    for (const name of ['ingestSite', 'ingestValidatedSite', 'SiteImportResult']) {
      expect(src, name).not.toMatch(new RegExp(`\\b${name}\\b`))
    }
  })

  it('is not imported by name anywhere in the app, libraries or the bot', () => {
    const offenders: string[] = []
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
        const rel = path.join(dir, entry.name)
        if (entry.isDirectory()) walk(rel)
        else if (/\.(ts|tsx)$/.test(entry.name) && /\b(ingestSite|ingestValidatedSite)\b/.test(read(rel))) offenders.push(rel)
      }
    }
    for (const dir of ['lib', 'app', 'bot']) if (fs.existsSync(path.join(ROOT, dir))) walk(dir)
    expect(offenders).toEqual([])
  })

  it('still bounds the sections and characters kept for one page', () => {
    expect(src).toContain('const MAX_CHUNKS_PER_PAGE = 150')
    expect(src).toContain('const MAX_CHARS_PER_PAGE = 600_000')
    expect(src).toMatch(/function applyPageCaps\(/)
    expect(src).toMatch(/chunksLeft <= 0\) break/)
    expect(src).toMatch(/len > charsLeft\) break/)
    expect(src.match(/applyPageCaps\(/g)!.length).toBeGreaterThanOrEqual(2)
  })
})
