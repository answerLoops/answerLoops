import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Frame, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { openEmbeddedWidget } from './helpers'

// The timeline card in a real browser, drawn from a saved conversation that
// holds a show_timeline call and its result: one vertical list at phone and
// desktop widths, the current stage highlighted with a visible "Now", long
// labels wrapping, and no sideways scrolling.
// Loaded inside an iframe on a customer page, as an embed is.

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.23' } })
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

const CARD = {
  title: 'How a request is reviewed',
  current: 2,
  stages: [
    { label: 'Submitted', detail: 'Your request reaches the review queue.' },
    { label: 'In review with our trust and safety team, start to finish', detail: 'A reviewer checks it within 2 business days.' },
    { label: 'Approved', detail: 'You get an email and the change goes live.' },
    { label: 'Closed', detail: 'The request is archived.' },
  ],
}

async function open(page: Page) {
  const t = token()
  const thread = [
    { id: 'u1', role: 'user', content: 'My request is in review. What happens next?' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Here is where it stands.',
      toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'show_timeline', arguments: JSON.stringify(CARD) } }],
    },
    { id: 't1', role: 'tool', toolCallId: 'call-1', content: JSON.stringify({ ok: true, data: CARD }) },
  ]
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    `al_chat:${t}`,
    JSON.stringify({ v: 1, savedAt: Date.now(), messages: thread }),
  ])
  const chat = await openEmbeddedWidget(page, t)
  await expect(chat.getByRole('region', { name: CARD.title })).toBeVisible()
  return chat
}

async function checkLayout(page: Page, chat: Frame, screenshot: string, { labelWraps }: { labelWraps: boolean }) {
  const card = chat.getByRole('region', { name: CARD.title })
  const items = card.getByRole('listitem')
  await expect(items).toHaveCount(4)

  // One vertical list: every stage starts at the same left edge, each below the last.
  const boxes = []
  for (const item of await items.all()) boxes.push((await item.boundingBox())!)
  for (let i = 1; i < boxes.length; i++) {
    expect(Math.abs(boxes[i].x - boxes[0].x)).toBeLessThan(1)
    expect(boxes[i].y).toBeGreaterThanOrEqual(boxes[i - 1].y + boxes[i - 1].height - 1)
  }

  // The current stage is announced and has a visible "Now".
  const current = card.locator('li[aria-current="step"]')
  await expect(current).toHaveCount(1)
  await expect(current).toContainText(CARD.stages[1].label)
  await expect(current.getByText('Now')).toBeVisible()

  // The long label stays inside the card, wrapping where the card is narrow.
  const label = current.getByText(CARD.stages[1].label)
  const lineHeight = await label.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
  const labelBox = (await label.boundingBox())!
  const cardBox = (await card.boundingBox())!
  if (labelWraps) expect(labelBox.height).toBeGreaterThan(lineHeight * 1.5)
  expect(labelBox.x + labelBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5)

  expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: screenshot })
}

test.describe('timeline card on a phone', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('is one vertical list with the current stage marked, and fits the screen', async ({ page }) => {
    const chat = await open(page)
    await checkLayout(page, chat, 'test-results/widget-timeline-375.png', { labelWraps: true })
  })
})

test.describe('timeline card on a desktop', () => {
  test.use({ viewport: { width: 520, height: 760 } })

  test('stays one vertical list on a wider window', async ({ page }) => {
    const chat = await open(page)
    await checkLayout(page, chat, 'test-results/widget-timeline-520.png', { labelWraps: false })
  })
})
