import postgres from 'postgres'
import { test, expect } from '@playwright/test'
import { DEFAULT_ORG_ID } from '../lib/db/schema'

// The workspace name (#818) in a real browser: the top bar shows it instead of
// a fixed label, an owner renames the workspace in Settings, General and the
// top bar follows without a reload, a long name is cut short in the top bar
// with the full name on hover, and the field fits a phone screen.

const sql = postgres(process.env.DATABASE_URL!, { max: 1 })
let original: string | null = null

test.beforeAll(async () => {
  const [row] = await sql`select name from orgs where id = ${DEFAULT_ORG_ID}`
  original = (row as { name: string }).name
})

test.afterAll(async () => {
  if (original !== null) await sql`update orgs set name = ${original} where id = ${DEFAULT_ORG_ID}`
  await sql.end()
})

const topBarName = (page: import('@playwright/test').Page) => page.getByTestId('workspace-name')

test.describe('workspace name on a wide screen', () => {
  test.use({ viewport: { width: 1400, height: 900 } })

  test('an owner renames the workspace and the top bar follows', async ({ page }) => {
    await sql`update orgs set name = ${'Acme Support'} where id = ${DEFAULT_ORG_ID}`
    await page.goto('/settings')
    await expect(topBarName(page)).toHaveText('Acme Support')
    await expect(page.getByText('Support command center')).toHaveCount(0)

    const field = page.getByLabel('Workspace name')
    await expect(field).toHaveValue('Acme Support')
    const save = page.getByRole('button', { name: 'Save name' })
    await expect(save).toBeDisabled()

    // The field stops at 48 characters.
    await field.fill('')
    await field.pressSequentially('N'.repeat(60))
    await expect(field).toHaveValue('N'.repeat(48))

    await field.fill('  Northwind Help Desk ')
    await save.click()
    await expect(page.getByRole('status')).toHaveText('Saved. The top bar now shows the new name.')
    await expect(topBarName(page)).toHaveText('Northwind Help Desk')
    await expect(field).toHaveValue('Northwind Help Desk')
    await page.screenshot({ path: 'test-results/workspace-name-1400.png' })
    const [row] = await sql`select name from orgs where id = ${DEFAULT_ORG_ID}`
    expect((row as { name: string }).name).toBe('Northwind Help Desk')

    // A name of spaces only cannot be saved.
    await field.fill('   ')
    await expect(save).toBeDisabled()
  })

  test('a long name is cut short in the top bar without moving anything', async ({ page }) => {
    const short = 'Acme'
    await sql`update orgs set name = ${short} where id = ${DEFAULT_ORG_ID}`
    await page.goto('/dashboard')
    const headerHeight = (await page.locator('header.dashboard-topbar').boundingBox())!.height

    const long = 'W'.repeat(48)
    await sql`update orgs set name = ${long} where id = ${DEFAULT_ORG_ID}`
    await page.goto('/dashboard')
    const name = topBarName(page)
    await expect(name).toHaveAttribute('title', long)
    // Capped at 20rem (the max-w-xs class), measured at the page's own font size.
    const cap = await page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize) * 20)
    expect((await name.boundingBox())!.width).toBeLessThanOrEqual(cap + 0.5)
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    expect((await page.locator('header.dashboard-topbar').boundingBox())!.height).toBe(headerHeight)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})

test.describe('workspace name on a tablet', () => {
  test.use({ viewport: { width: 768, height: 900 } })

  test('a 48-character name fits the top bar with an ellipsis', async ({ page }) => {
    await sql`update orgs set name = ${'Northwind Customer Success and Community Support'} where id = ${DEFAULT_ORG_ID}`
    await page.goto('/dashboard')
    const name = topBarName(page)
    await expect(name).toBeVisible()
    expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})

test.describe('workspace name on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true })

  test('the Settings field fits with nothing scrolling sideways', async ({ page }) => {
    await sql`update orgs set name = ${'Acme Support'} where id = ${DEFAULT_ORG_ID}`
    await page.goto('/settings')
    const field = page.getByLabel('Workspace name')
    await expect(field).toHaveValue('Acme Support')
    const box = (await field.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(375)
    expect((await page.getByRole('button', { name: 'Save name' }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/workspace-name-375.png' })
  })
})
