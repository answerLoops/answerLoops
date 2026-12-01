import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Frame, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { openEmbeddedWidget } from './helpers'

// The key facts card in a real browser, drawn from a saved conversation that
// holds a show_key_facts call and its result: stacked on a touch phone at
// 375px, side by side with a mouse (three in a row, four as two by two),
// values in the brand color, long text wrapping without splitting a word, and
// no sideways scrolling.
// Loaded inside an iframe on a customer page, as an embed is.

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.22' } })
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

type Fact = { value: string; label: string }

const THREE: Fact[] = [
  { value: '24 hours', label: 'First response' },
  { value: '100 requests per minute', label: 'Rate limit for each API key, any plan' },
  { value: '5 seats', label: 'Included on Pro' },
]
const FOUR: Fact[] = [...THREE, { value: '10 GB', label: 'Upload limit' }]
const SHORT: Fact[] = [
  { value: '24 hours', label: 'First response' },
  { value: '10 GB', label: 'Upload limit' },
  { value: '5 seats', label: 'Included on Pro' },
]

async function open(page: Page, facts: Fact[]) {
  const t = token()
  const card = { title: 'Support at a glance', facts }
  const thread = [
    { id: 'u1', role: 'user', content: 'What are the limits?' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Here are the numbers.',
      toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'show_key_facts', arguments: JSON.stringify(card) } }],
    },
    { id: 't1', role: 'tool', toolCallId: 'call-1', content: JSON.stringify({ ok: true, data: card }) },
  ]
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    `al_chat:${t}`,
    JSON.stringify({ v: 1, savedAt: Date.now(), messages: thread }),
  ])
  const chat = await openEmbeddedWidget(page, t)
  await expect(chat.getByRole('region', { name: card.title })).toBeVisible()
  return chat
}

/** The box of each fact (its value and label together), in order. */
async function factBoxes(chat: Frame) {
  const boxes = []
  for (const dd of await chat.getByRole('definition').all()) {
    boxes.push((await dd.locator('..').boundingBox())!)
  }
  return boxes
}

/** Whether every word of every value and label sits on one line, never split across two. */
async function noWordSplit(chat: Frame) {
  const split = await chat.locator('dl').evaluate((dl) => {
    const broken: string[] = []
    for (const el of dl.querySelectorAll('dt, dd')) {
      const node = el.firstChild
      if (!node || node.nodeType !== Node.TEXT_NODE) continue
      const text = node.textContent ?? ''
      for (const m of text.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(node, m.index!)
        range.setEnd(node, m.index! + m[0].length)
        if (range.getClientRects().length > 1) broken.push(m[0])
      }
    }
    return broken
  })
  expect(split).toEqual([])
}

async function noSidewaysScroll(chat: Frame) {
  expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

test.describe('key facts on a touch phone', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('stacks the facts and fits the screen', async ({ page }) => {
    const chat = await open(page, FOUR)
    const boxes = await factBoxes(chat)
    expect(boxes).toHaveLength(4)
    for (let i = 1; i < boxes.length; i++) {
      expect(Math.abs(boxes[i].x - boxes[0].x)).toBeLessThan(1)
      expect(boxes[i].y).toBeGreaterThan(boxes[i - 1].y + boxes[i - 1].height - 1)
    }
    // Every fact stays inside the card.
    const card = (await chat.getByRole('region', { name: 'Support at a glance' }).boundingBox())!
    for (const box of boxes) expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5)
    await noWordSplit(chat)
    await noSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-key-facts-375.png' })
  })
})

test.describe('key facts with a mouse', () => {
  test.use({ viewport: { width: 380, height: 640 } })

  test('sets three short facts side by side in one row', async ({ page }) => {
    const chat = await open(page, SHORT)
    const boxes = await factBoxes(chat)
    expect(boxes).toHaveLength(3)
    for (let i = 1; i < boxes.length; i++) {
      expect(Math.abs(boxes[i].y - boxes[0].y)).toBeLessThan(1)
      expect(boxes[i].x).toBeGreaterThan(boxes[i - 1].x + boxes[i - 1].width - 1)
    }
    await noWordSplit(chat)
    await noSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-key-facts-desktop-3.png' })
  })

  test('wraps a long value and label inside its box, never splitting a word, and keeps every fact inside the card', async ({ page }) => {
    const chat = await open(page, THREE)
    const boxes = await factBoxes(chat)
    const card = (await chat.getByRole('region', { name: 'Support at a glance' }).boundingBox())!
    for (const box of boxes) expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5)
    const longBox = boxes[1]
    for (const text of [THREE[1].value, THREE[1].label]) {
      const el = chat.getByText(text)
      const lineHeight = await el.evaluate((e) => parseFloat(getComputedStyle(e).lineHeight))
      const box = (await el.boundingBox())!
      expect(box.height).toBeGreaterThan(lineHeight * 1.5)
      expect(box.x + box.width).toBeLessThanOrEqual(longBox.x + longBox.width + 0.5)
    }
    await noWordSplit(chat)
    await noSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-key-facts-desktop-long.png' })
  })

  test('sets four facts two by two, with the values in the readable brand color', async ({ page }) => {
    const chat = await open(page, FOUR)
    const [a, b, c, d] = await factBoxes(chat)
    expect(Math.abs(a.y - b.y)).toBeLessThan(1)
    expect(Math.abs(c.y - d.y)).toBeLessThan(1)
    expect(c.y).toBeGreaterThan(a.y + Math.min(a.height, b.height) - 1)
    expect(Math.abs(a.x - c.x)).toBeLessThan(1)

    const [valueColor, brandLink] = await chat.getByText('24 hours').evaluate((el) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--color-brand-link)'
      document.body.append(probe)
      const brand = getComputedStyle(probe).color
      probe.remove()
      return [getComputedStyle(el).color, brand]
    })
    expect(valueColor).toBe(brandLink)
    await noWordSplit(chat)
    await noSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-key-facts-desktop-4.png' })
  })
})
