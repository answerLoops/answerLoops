import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'

// Bubble side (#351) in a real browser: a stand-in customer page loads
// public/widget.js (served from the app under test through a second host name,
// as in widget-keyboard.spec.ts). The side the owner chose is served by the
// settings lookup and drawn by the script, the right stays the default, and on
// a phone-width browser the open chat still fills the screen with its close
// button in the top right. The e2e server is self-hosted, so the plan includes
// customization.

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.28' } })

const CUSTOMER_HOST = 'customer.localhost'
const CUSTOMER_PAGE = `http://${CUSTOMER_HOST}/help`
const APP = 'http://app.localhost'
const sql = postgres(process.env.DATABASE_URL!, { max: 1 })
let previous: { widget_allowed_origins: string | null; widget_lead_capture_mode: string; widget_bubble_side: string | null } | null = null

test.beforeAll(async () => {
  const [row] = await sql`select widget_allowed_origins, widget_lead_capture_mode, widget_bubble_side from orgs where id = ${DEFAULT_ORG_ID}`
  previous = row as typeof previous
  await sql`update orgs set widget_allowed_origins = ${CUSTOMER_HOST}, widget_lead_capture_mode = 'off' where id = ${DEFAULT_ORG_ID}`
})

test.afterAll(async () => {
  if (previous) {
    await sql`update orgs set widget_allowed_origins = ${previous.widget_allowed_origins}, widget_lead_capture_mode = ${previous.widget_lead_capture_mode}, widget_bubble_side = ${previous.widget_bubble_side} where id = ${DEFAULT_ORG_ID}`
  }
  await sql.end()
})

function token(): string {
  return (JSON.parse(fs.readFileSync(WIDGET_TOKEN_FILE, 'utf-8')) as { token: string }).token
}

async function openCustomerPage(page: Page, baseURL: string) {
  await page.route(`${APP}/**`, async (route) => {
    const url = new URL(route.request().url())
    try {
      const response = await route.fetch({ url: `${baseURL}${url.pathname}${url.search}` })
      await route.fulfill({ response })
    } catch {
      // A request still in flight when the test finished.
    }
  })
  await page.route(CUSTOMER_PAGE, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><h1>Help</h1><a id="before" href="#top">Before</a><script src="${APP}/widget.js" data-widget-id="${token()}" data-base-url="${APP}"></script></body></html>`,
    })
  )
  await page.goto(CUSTOMER_PAGE)
  await expect(page.locator('#cp-widget-bubble')).toBeVisible()
}


async function setSide(side: string | null) {
  await sql`update orgs set widget_bubble_side = ${side} where id = ${DEFAULT_ORG_ID}`
}

async function openPanel(page: Page) {
  await page.locator('#cp-widget-bubble').click()
  const panel = page.locator('#cp-widget-panel')
  await expect(panel).toHaveClass(/cp-open/)
  // Wait out the short open animation so the boxes measured are final.
  await expect.poll(() => panel.evaluate((el) => getComputedStyle(el).transform)).toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/)
}

const box = (page: Page, selector: string) =>
  page.locator(selector).evaluate((el) => {
    const r = el.getBoundingClientRect()
    return { left: r.left, right: r.right, top: r.top, width: r.width }
  })

test.describe('bubble side on a desktop', () => {
  test.use({ viewport: { width: 1400, height: 1000 } })

  test('the bubble and window sit in the bottom right by default', async ({ page, baseURL }) => {
    await setSide(null)
    await openCustomerPage(page, baseURL!)
    expect((await box(page, '#cp-widget-bubble')).right).toBe(1400 - 24)
    await openPanel(page)
    expect((await box(page, '#cp-widget-panel')).right).toBe(1400 - 24)
  })

  test('the bubble and window move to the bottom left when the owner chooses it', async ({ page, baseURL }) => {
    await setSide('left')
    await openCustomerPage(page, baseURL!)
    expect((await box(page, '#cp-widget-bubble')).left).toBe(24)
    await openPanel(page)
    expect((await box(page, '#cp-widget-panel')).left).toBe(24)
  })
})

test.describe('bubble side on a phone', () => {
  test.use({ viewport: { width: 375, height: 700 } })

  for (const side of [null, 'left'] as const) {
    test(`the ${side ?? 'default (right)'} side fits the screen and the close button is top right when open`, async ({ page, baseURL }) => {
      await setSide(side)
      await openCustomerPage(page, baseURL!)
      const closed = await box(page, '#cp-widget-bubble')
      expect(closed.left).toBeGreaterThanOrEqual(0)
      expect(closed.right).toBeLessThanOrEqual(375)
      await openPanel(page)
      expect(await box(page, '#cp-widget-panel')).toMatchObject({ left: 0, width: 375 })
      const close = await box(page, '#cp-widget-bubble')
      expect(close.right).toBe(375 - 8)
      expect(close.top).toBe(8)
      await expect(page.locator('#cp-widget-bubble')).toHaveAttribute('aria-label', 'Close support chat')
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    })
  }
})
