import { randomInt, randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'
import { encode } from 'next-auth/jwt'
import postgres from 'postgres'

test.use({ storageState: { cookies: [], origins: [] } })

test('an owner can stop a queued website import from Sources at 375px', async ({ page, context, baseURL }) => {
  const db = postgres(process.env.DATABASE_URL!, { max: 1 })
  // Global setup inserts fixed IDs without advancing their sequences.
  const orgId = randomInt(1_000_000_000, 2_000_000_000)
  const userId = randomInt(1_000_000_000, 2_000_000_000)
  const slug = `website-controls-${randomUUID()}`
  const email = `${slug}@example.test`
  const host = `${slug}.example.test`
  const siteRoot = `https://${host}/guide`
  const linkedPage = `${siteRoot}/setup`
  const standalone = `https://${host}/standalone`
  let fixture: { siteId: number; jobId: number; sourceIds: number[] } | undefined

  try {
    fixture = await db.begin(async (tx) => {
      await tx`INSERT INTO orgs (id, name, slug, onboarded_at)
        VALUES (${orgId}, 'Website controls workspace', ${slug}, now())`
      await tx`INSERT INTO users (id, email, name, provider, terms_accepted_at, terms_version)
        VALUES (${userId}, ${email}, 'Website owner', 'test', now(), 'e2e')`
      await tx`INSERT INTO memberships (user_id, org_id, role) VALUES (${userId}, ${orgId}, 'owner')`

      const [site] = await tx<{ id: number }[]>`
        INSERT INTO kb_url_sites (org_id, host, root_url, path_prefix, page_cap, pages_found)
        VALUES (${orgId}, ${host}, ${siteRoot}, '/guide', 2, 2) RETURNING id
      `
      const [linkedSource, standaloneSource] = await tx<{ id: number }[]>`
        INSERT INTO kb_sources (org_id, filename, file_type, size_bytes)
        VALUES (${orgId}, ${linkedPage}, 'url', 100), (${orgId}, ${standalone}, 'url', 100)
        RETURNING id
      `
      await tx`INSERT INTO kb_url_pages (org_id, site_id, url, status, source_id)
        VALUES (${orgId}, ${site.id}, ${linkedPage}, 'ingested', ${linkedSource.id}),
               (${orgId}, ${site.id}, ${siteRoot + '/install'}, 'pending', NULL)`
      const [job] = await tx<{ id: number }[]>`
        INSERT INTO kb_sync_jobs (org_id, site_id, site_host, kind, status, progress, total, not_before)
        VALUES (${orgId}, ${site.id}, ${host}, 'url_site', 'queued', 1, 2, now() + interval '1 day')
        RETURNING id
      `
      return { siteId: site.id, jobId: job.id, sourceIds: [linkedSource.id, standaloneSource.id] }
    })

    const sessionCookie = 'authjs.session-token'
    const value = await encode({
      secret: process.env.AUTH_SECRET!,
      salt: sessionCookie,
      token: { sub: String(userId), userId: String(userId), orgId, name: 'Website owner', email },
    })
    await context.addCookies([{ name: sessionCookie, value, url: baseURL!, httpOnly: true }])

    await page.setViewportSize({ width: 375, height: 900 })
    await page.goto('/kb')
    const websites = page.getByRole('region', { name: 'Websites' })
    await expect(websites.getByRole('heading', { name: siteRoot })).toBeVisible()
    await expect(websites.getByText('Waiting until tomorrow to read more pages.')).toBeVisible()
    await expect(page.getByRole('checkbox', { name: `Select ${standalone}` })).toBeVisible()
    await expect(page.getByRole('checkbox', { name: `Select ${linkedPage}` })).toHaveCount(0)
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)

    const path = `/api/kb/sites/${fixture.siteId}/cancel`
    const cancellation = page.waitForResponse((response) =>
      new URL(response.url()).pathname === path && response.request().method() === 'POST',
    )
    await websites.getByRole('button', { name: 'Stop', exact: true }).click()
    const response = await cancellation
    expect(response.ok()).toBe(true)
    expect(await response.json()).toEqual({ status: 'cancelled' })
    await expect(websites.getByText('Stopped', { exact: true })).toBeVisible()
    await expect(websites.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
    const [job] = await db`SELECT status FROM kb_sync_jobs WHERE id = ${fixture.jobId} AND org_id = ${orgId}`
    expect(job?.status).toBe('cancelled')
  } finally {
    try {
      if (fixture) {
        const { siteId, sourceIds } = fixture
        await db.begin(async (tx) => {
          await tx`DELETE FROM kb_url_sites WHERE id = ${siteId} AND org_id = ${orgId}`
          await tx`DELETE FROM kb_sources WHERE id IN ${tx(sourceIds)} AND org_id = ${orgId}`
          await tx`DELETE FROM rate_limit_buckets WHERE key = ${`kb-site-control:${orgId}`}`
          await tx`DELETE FROM memberships WHERE org_id = ${orgId} AND user_id = ${userId}`
          await tx`DELETE FROM orgs WHERE id = ${orgId} AND slug = ${slug}`
          await tx`DELETE FROM users WHERE id = ${userId} AND email = ${email}`
        })
      }
    } finally {
      await db.end({ timeout: 5 })
    }
  }
})
