import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Frame, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { openEmbeddedWidget } from './helpers'

// The comparison card in a real browser, drawn from a saved conversation that
// holds a show_comparison call and its result: stacked on a 375px touch phone
// with the highlighted option still marked, side by side with a mouse, long
// titles wrapping, and no sideways scrolling.
// Loaded inside an iframe on a customer page, as an embed is.

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.24' } })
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

type Option = { title: string; value?: string; points: string[] }
const STARTER: Option = { title: 'Starter', value: '$29/mo', points: ['1 workspace', 'Email support'] }
const PRO: Option = { title: 'Professional for growing teams', value: '$79/mo', points: ['5 workspaces', 'Priority support from our team'] }
const ENTERPRISE: Option = { title: 'Enterprise', points: ['Unlimited workspaces', 'A named contact'] }
const TEAM: Option = { title: 'Team', value: '$49/mo', points: ['3 workspaces'] }

async function open(page: Page, options: Option[], highlighted?: number) {
  const t = token()
  const card = { title: 'Our plans', options, ...(highlighted ? { highlighted } : {}) }
  const thread = [
    { id: 'u1', role: 'user', content: 'What is the difference between your plans?' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Here is how they compare.',
      toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'show_comparison', arguments: JSON.stringify(card) } }],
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

/** The box of each option, in order. */
async function optionBoxes(chat: Frame) {
  const boxes = []
  for (const heading of await chat.getByRole('heading', { level: 4 }).all()) {
    boxes.push((await heading.locator('xpath=ancestor::li[1]').boundingBox())!)
  }
  return boxes
}

async function insideCardAndNoSidewaysScroll(chat: Frame) {
  const card = (await chat.getByRole('region', { name: 'Our plans' }).boundingBox())!
  for (const box of await optionBoxes(chat)) {
    expect(box.x).toBeGreaterThanOrEqual(card.x - 0.5)
    expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5)
  }
  expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

test.describe('comparison on a touch phone', () => {
  test.use({ viewport: { width: 375, height: 900 }, hasTouch: true, isMobile: true })

  test('stacks the options with the highlighted one still marked, and fits the screen', async ({ page }) => {
    const chat = await open(page, [STARTER, PRO, ENTERPRISE], 2)
    const boxes = await optionBoxes(chat)
    expect(boxes).toHaveLength(3)
    for (let i = 1; i < boxes.length; i++) {
      expect(Math.abs(boxes[i].x - boxes[0].x)).toBeLessThan(1)
      expect(boxes[i].y).toBeGreaterThan(boxes[i - 1].y + boxes[i - 1].height - 1)
    }
    const pro = chat.getByRole('heading', { name: PRO.title }).locator('xpath=ancestor::li[1]')
    await expect(pro.getByText('Recommended')).toBeVisible()
    const [proBorder, starterBorder] = await Promise.all([
      pro.evaluate((el) => getComputedStyle(el).borderTopColor),
      chat.getByRole('heading', { name: 'Starter' }).locator('xpath=ancestor::li[1]').evaluate((el) => getComputedStyle(el).borderTopColor),
    ])
    expect(proBorder).not.toBe(starterBorder)
    await insideCardAndNoSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-comparison-375.png' })
  })
})

test.describe('comparison with a mouse', () => {
  test.use({ viewport: { width: 380, height: 760 } })

  test('sets two options side by side in the default window, wrapping a long title', async ({ page }) => {
    const chat = await open(page, [STARTER, PRO])
    const [a, b] = await optionBoxes(chat)
    expect(Math.abs(a.y - b.y)).toBeLessThan(1)
    expect(b.x).toBeGreaterThan(a.x + a.width - 1)
    const title = chat.getByRole('heading', { name: PRO.title })
    const lineHeight = await title.evaluate((el) => parseFloat(getComputedStyle(el).lineHeight))
    expect((await title.boundingBox())!.height).toBeGreaterThan(lineHeight * 1.5)
    await expect(chat.getByText('Recommended')).toHaveCount(0)
    await insideCardAndNoSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-comparison-380.png' })
  })

  test('sets four options two by two', async ({ page }) => {
    const chat = await open(page, [STARTER, TEAM, PRO, ENTERPRISE], 3)
    const [a, b, c, d] = await optionBoxes(chat)
    expect(Math.abs(a.y - b.y)).toBeLessThan(1)
    expect(Math.abs(c.y - d.y)).toBeLessThan(1)
    expect(c.y).toBeGreaterThan(a.y + Math.min(a.height, b.height) - 1)
    await insideCardAndNoSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-comparison-380-four.png' })
  })
})

test.describe('comparison with a mouse in a large window', () => {
  test.use({ viewport: { width: 520, height: 760 } })

  test('sets three options side by side in one row', async ({ page }) => {
    const chat = await open(page, [STARTER, PRO, ENTERPRISE], 2)
    const boxes = await optionBoxes(chat)
    for (let i = 1; i < boxes.length; i++) expect(Math.abs(boxes[i].y - boxes[0].y)).toBeLessThan(1)
    await insideCardAndNoSidewaysScroll(chat)
    await page.screenshot({ path: 'test-results/widget-comparison-520.png' })
  })
})
