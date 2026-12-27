import { randomInt, randomUUID } from 'node:crypto'
import postgres from 'postgres'
import { test, expect, type Page } from '@playwright/test'
import { DEFAULT_ORG_ID } from '../lib/db/schema'

// Daily email links (#833) in a real browser. Every link in the email opens
// through /go/<workspace id>?to=<page>. A signed-in member lands on the page
// in that workspace, a signed-out visitor is sent to sign in and comes back to
// the same link, someone who is not a member sees the no-access page, and a
// page the email does not link to opens the dashboard instead.
//
// The seeded user (global-setup.ts) is the owner of DEFAULT_ORG_ID. A second
// workspace is created here with no membership for that user, so the
// no-access case uses a workspace that really exists.

const sql = postgres(process.env.DATABASE_URL!, { max: 1 })
const otherOrgId = randomInt(1_000_000_000, 2_000_000_000)
const otherSlug = `digest-links-${randomUUID()}`

/** The link the email uses for `to` in workspace `orgId`. */
const goLink = (orgId: number, to: string) => `/go/${orgId}?to=${encodeURIComponent(to)}`

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test.beforeAll(async () => {
  await sql`INSERT INTO orgs (id, name, slug, onboarded_at)
    VALUES (${otherOrgId}, 'Someone Else', ${otherSlug}, now())`
})

test.afterAll(async () => {
  try {
    await sql`DELETE FROM orgs WHERE id = ${otherOrgId} AND slug = ${otherSlug}`
  } finally {
    await sql.end()
  }
})

test.describe('daily email links, signed in', () => {
  test('a member opens the past-target link and lands on the filtered ticket list', async ({ page }) => {
    await page.goto(goLink(DEFAULT_ORG_ID, '/tickets?pastTarget=1'))

    await expect(page).toHaveURL(/\/tickets\?pastTarget=1$/)
    const indicator = page.getByTestId('card-filter-indicator')
    await expect(indicator).toBeVisible()
    await expect(indicator).toContainText('Open or in progress past target')
  })

  test('a workspace the person is not a member of shows the no-access page', async ({ page }) => {
    await page.goto(goLink(otherOrgId, '/tickets?pastTarget=1'))

    await expect(page).toHaveURL(/\/no-access$/)
    await expect(page.getByRole('heading', { name: "You don't have access to this workspace." })).toBeVisible()
    await expect(page.getByText('Someone Else')).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Go to your dashboard' })).toHaveAttribute('href', '/dashboard')
  })

  test('a workspace id that does not exist shows the no-access page', async ({ page }) => {
    await page.goto(goLink(2_147_000_000, '/leads'))

    await expect(page).toHaveURL(/\/no-access$/)
    await expect(page.getByRole('heading', { name: "You don't have access to this workspace." })).toBeVisible()
  })

  test('a page the email does not link to opens the dashboard', async ({ page }) => {
    for (const to of ['/settings', '/nowhere', 'https://example.com/tickets']) {
      await page.goto(goLink(DEFAULT_ORG_ID, to))
      await expect(page, `to=${to}`).toHaveURL(/\/dashboard$/)
    }

    // No `to` at all also opens the dashboard.
    await page.goto(`/go/${DEFAULT_ORG_ID}`)
    await expect(page).toHaveURL(/\/dashboard$/)
  })
})

test.describe('daily email links, signed out', () => {
  test.use({ storageState: { cookies: [], origins: [] } })

  test('a signed-out visit goes to sign in and carries the link as callbackUrl', async ({ page }) => {
    const link = goLink(DEFAULT_ORG_ID, '/tickets?pastTarget=1')
    await page.goto(link)

    await expect(page).toHaveURL(/\/login\?/)
    expect(new URL(page.url()).searchParams.get('callbackUrl')).toBe(link)
  })
})

test.describe('no-access page on a phone', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('fits a 375px screen with nothing scrolling sideways', async ({ page }) => {
    await page.goto(goLink(otherOrgId, '/tickets'))

    await expect(page).toHaveURL(/\/no-access$/)
    await expect(page.getByRole('heading', { name: "You don't have access to this workspace." })).toBeVisible()
    await expect(page.getByRole('link', { name: 'Go to your dashboard' })).toBeVisible()
    expect(await fits(page)).toBe(true)
    await page.screenshot({ path: 'test-results/daily-digest-no-access-375.png', fullPage: true, animations: 'disabled' })
  })
})
