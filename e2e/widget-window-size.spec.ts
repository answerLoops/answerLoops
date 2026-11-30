import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'

// Chat window sizes (#352) in a real browser: a stand-in customer page loads
// public/widget.js (served from the app under test through a second host name,
// as in widget-keyboard.spec.ts). The size the owner chose is served by the
// settings lookup and drawn by the script, small stays today's size, and every
// size fits inside a small browser window. The e2e server is self-hosted, so
// the plan includes customization.

const CUSTOMER_HOST = 'customer.localhost'
const CUSTOMER_PAGE = `http://${CUSTOMER_HOST}/help`
const APP = 'http://app.localhost'
const sql = postgres(process.env.DATABASE_URL!, { max: 1 })
let previous: { widget_allowed_origins: string | null; widget_lead_capture_mode: string; widget_window_size: string | null } | null = null

test.beforeAll(async () => {
  const [row] = await sql`select widget_allowed_origins, widget_lead_capture_mode, widget_window_size from orgs where id = ${DEFAULT_ORG_ID}`
  previous = row as typeof previous
  await sql`update orgs set widget_allowed_origins = ${CUSTOMER_HOST}, widget_lead_capture_mode = 'off' where id = ${DEFAULT_ORG_ID}`
})

test.afterAll(async () => {
  if (previous) {
    await sql`update orgs set widget_allowed_origins = ${previous.widget_allowed_origins}, widget_lead_capture_mode = ${previous.widget_lead_capture_mode}, widget_window_size = ${previous.widget_window_size} where id = ${DEFAULT_ORG_ID}`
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


async function setSize(size: string | null) {
  await sql`update orgs set widget_window_size = ${size} where id = ${DEFAULT_ORG_ID}`
}

/** The panel's size once open, in CSS pixels. */
async function openPanelSize(page: Page) {
  await page.locator('#cp-widget-bubble').click()
  const panel = page.locator('#cp-widget-panel')
  await expect(panel).toHaveClass(/cp-open/)
  // The panel opens with a short scale animation; wait for it to finish so the
  // box on screen is the window's real size.
  await expect.poll(() => panel.evaluate((el) => getComputedStyle(el).transform)).toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/)
  return panel.evaluate((el) => {
    const r = el.getBoundingClientRect()
    // clientWidth/Height: the window's own size, without its 1px border.
    return { width: el.clientWidth, height: el.clientHeight, right: r.right, bottom: r.bottom }
  })
}

test.describe('chat window sizes on a desktop', () => {
  test.use({ viewport: { width: 1400, height: 1000 } })

  for (const [size, width, height] of [
    [null, 380, 580],
    ['medium', 440, 680],
    ['large', 520, 760],
  ] as const) {
    test(`draws the ${size ?? 'default (small)'} window at ${width} by ${height}`, async ({ page, baseURL }) => {
      await setSize(size)
      await openCustomerPage(page, baseURL!)
      const box = await openPanelSize(page)
      expect(box.width).toBe(width)
      expect(box.height).toBe(height)
    })
  }
})

test.describe('chat window sizes in a small browser window', () => {
  test.use({ viewport: { width: 500, height: 600 } })

  test('a large window shrinks to fit, never past the edge of the page', async ({ page, baseURL }) => {
    await setSize('large')
    await openCustomerPage(page, baseURL!)
    const box = await openPanelSize(page)
    expect(box.width).toBeLessThan(520)
    expect(box.height).toBeLessThan(760)
    expect(box.right).toBeLessThanOrEqual(500)
    expect(box.bottom).toBeLessThanOrEqual(600)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  })
})
