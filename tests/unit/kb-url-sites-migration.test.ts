import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const siteMigration = readFileSync('drizzle/0119_kb_url_sites.sql', 'utf8')
const dedupeMigration = readFileSync('drizzle/0120_kb_url_source_dedupe.sql', 'utf8')

describe('website import storage migrations', () => {
  it('creates sites, batches, and pages with tenant-scoped site links', () => {
    for (const table of ['kb_url_sites', 'kb_url_batches', 'kb_url_pages']) {
      expect(siteMigration).toMatch(new RegExp(`CREATE TABLE (?:IF NOT EXISTS )?${table}\\s*\\(`))
    }
    expect(siteMigration).toMatch(/FOREIGN KEY\s*\(site_id, org_id\)\s+REFERENCES kb_url_sites\s*\(id, org_id\)\s+ON DELETE CASCADE/)
    expect(siteMigration).toMatch(/FOREIGN KEY\s*\(site_id, org_id, site_host\)\s+REFERENCES kb_url_sites\s*\(id, org_id, host\)/)
    expect(siteMigration).toMatch(/UNIQUE\s*\(site_id, url\)/)
  })

  it('enforces the two running-site limits in the database', () => {
    for (const column of ['org_id', 'site_host']) {
      expect(siteMigration).toMatch(new RegExp(
        `CREATE UNIQUE INDEX [^\\n]+\\s+ON kb_sync_jobs \\(${column}\\)\\s+WHERE kind = 'url_site' AND status = 'running'`
      ))
    }
  })

  it('archives duplicates before enforcing the URL-only source key', () => {
    const lastArchive = Math.max(
      dedupeMigration.indexOf('INSERT INTO kb_articles_dedupe_0120'),
      dedupeMigration.indexOf('INSERT INTO kb_sources_dedupe_0120')
    )
    expect(dedupeMigration).toContain('INSERT INTO kb_articles_dedupe_0120')
    expect(dedupeMigration).toContain('INSERT INTO kb_sources_dedupe_0120')
    expect(dedupeMigration.indexOf('DELETE FROM kb_sources')).toBeGreaterThan(lastArchive)
    expect(dedupeMigration).toMatch(/CREATE UNIQUE INDEX (?:IF NOT EXISTS )?kb_sources_url_unique\s+ON kb_sources\s*\(org_id, filename\)\s+WHERE file_type = 'url'/)
  })
})
