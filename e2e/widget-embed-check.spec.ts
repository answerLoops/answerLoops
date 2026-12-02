import fs from 'fs'
import postgres from 'postgres'
import { test, expect } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { CUSTOMER_PAGE, openEmbeddedWidget } from './helpers'

// How the widget page answers depending on how the browser loaded it, for a
// widget whose allowed domains list the customer's site. Inside an iframe on
// that site the chat renders. Opened as its own tab with the same site as the
// referrer, it shows the "opens inside the chat panel" message instead of the
// chat (lib/widget/fetch-metadata.ts).

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.27' } })
const sql = postgres(process.env.DATABASE_URL!, { max: 1 })
let previous: { widget_allowed_origins: string | null; widget_lead_capture_mode: string } | null = null

test.beforeAll(async () => {
  const [row] = await sql`select widget_allowed_origins, widget_lead_capture_mode from orgs where id = ${DEFAULT_ORG_ID}`
  previous = row as typeof previous
  await sql`update orgs set widget_allowed_origins = 'customer.example', widget_lead_capture_mode = 'off' where id = ${DEFAULT_ORG_ID}`
})

test.afterAll(async () => {
  if (previous) {
    await sql`update orgs set widget_allowed_origins = ${previous.widget_allowed_origins}, widget_lead_capture_mode = ${previous.widget_lead_capture_mode} where id = ${DEFAULT_ORG_ID}`
  }
  await sql.end()
})

function token(): string {
  return (JSON.parse(fs.readFileSync(WIDGET_TOKEN_FILE, 'utf-8')) as { token: string }).token
}

const NOT_EMBEDDED = 'This chat opens inside the chat panel on a website.'

test.describe('widget: how the page was loaded', () => {
  test('renders the chat inside an iframe on a listed site', async ({ page }) => {
    const chat = await openEmbeddedWidget(page, token())
    await expect(chat.getByPlaceholder('Ask a question…')).toBeVisible()
    await expect(chat.getByText(NOT_EMBEDDED)).toHaveCount(0)
  })

  test('opened as its own tab with a listed site as the referrer, it explains where the chat opens', async ({ page }) => {
    await page.goto(`/widget/${token()}`, { referer: CUSTOMER_PAGE })
    await expect(page.getByText(NOT_EMBEDDED)).toBeVisible()
    await expect(page.getByText('Add the embed script from AI Chat in your answerLoops dashboard to your page, then open the chat from its button.')).toBeVisible()
    await expect(page.getByPlaceholder('Ask a question…')).toHaveCount(0)
  })
})
