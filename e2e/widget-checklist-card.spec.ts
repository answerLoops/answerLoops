import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { embeddedWidgetFrame, openEmbeddedWidget } from './helpers'

// The checklist card in a real browser at phone width: drawn from a saved
// conversation that holds a show_checklist call and its result, ticked by tap
// and by keyboard, comfortable to tap, no sideways scrolling, and the ticks are
// gone after a reload.
// Loaded inside an iframe on a customer page, as an embed is.

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.21' } })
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

const CHECKLIST = {
  title: 'Before you connect Slack',
  items: [
    'A Slack workspace where you are an admin',
    'The channel you want questions to come from, already created and with the answerLoops app invited to it so it can read new messages',
    'Your answerLoops workspace owner account',
  ],
}

const THREAD = [
  { id: 'u1', role: 'user', content: 'What do I need before connecting Slack?' },
  {
    id: 'a1',
    role: 'assistant',
    content: 'Here is what to have ready.',
    toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'show_checklist', arguments: JSON.stringify(CHECKLIST) } }],
  },
  { id: 't1', role: 'tool', toolCallId: 'call-1', content: JSON.stringify({ ok: true, data: CHECKLIST }) },
]

async function open(page: Page) {
  const t = token()
  await page.addInitScript(
    ([key, value]) => {
      // Seed once, so a reload shows the same saved conversation, not a re-seeded one.
      if (!sessionStorage.getItem('seeded')) {
        localStorage.setItem(key, value)
        sessionStorage.setItem('seeded', '1')
      }
    },
    [`al_chat:${t}`, JSON.stringify({ v: 1, savedAt: Date.now(), messages: THREAD })]
  )
  const chat = await openEmbeddedWidget(page, t)
  await expect(chat.getByRole('region', { name: CHECKLIST.title })).toBeVisible()
  return chat
}

test.describe('checklist card on a phone', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('ticks by tap, fits the screen with comfortable targets, and keeps nothing after a reload', async ({ page }) => {
    let chat = await open(page)
    const first = chat.getByRole('checkbox', { name: CHECKLIST.items[0] })
    await expect(first).not.toBeChecked()
    await chat.getByText(CHECKLIST.items[0]).tap()
    await expect(first).toBeChecked()
    await chat.getByText(CHECKLIST.items[0]).tap()
    await expect(first).not.toBeChecked()

    for (const item of CHECKLIST.items) {
      const row = chat.getByRole('checkbox', { name: item }).locator('xpath=ancestor::label[1]')
      expect((await row.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }
    expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await chat.getByText(CHECKLIST.items[1]).tap()
    await page.screenshot({ path: 'test-results/widget-checklist-375.png' })

    // Reload the customer page, which loads the chat again inside its iframe.
    await page.reload()
    chat = await embeddedWidgetFrame(page)
    await expect(chat.getByRole('region', { name: CHECKLIST.title })).toBeVisible()
    await expect(chat.getByRole('checkbox', { name: CHECKLIST.items[1] })).not.toBeChecked()
  })
})

test.describe('checklist card with a keyboard', () => {
  test('Space ticks the focused item', async ({ page }) => {
    const chat = await open(page)
    const first = chat.getByRole('checkbox', { name: CHECKLIST.items[0] })
    await first.focus()
    await page.keyboard.press('Space')
    await expect(first).toBeChecked()
  })
})
