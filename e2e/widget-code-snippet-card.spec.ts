import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Frame, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { openEmbeddedWidget } from './helpers'

// The code snippet card in a real browser, drawn from a saved conversation
// that holds a show_code_snippet call and its result: a long line scrolls
// inside the code box and never makes the page scroll sideways, Copy puts the
// exact code on the clipboard and reads "Copied" before going back to "Copy",
// and it all works with the keyboard.
// Loaded inside an iframe on a customer page, as an embed is.

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.25' } })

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

const CODE = [
  '<script src="https://cdn.acme.test/widget.js" data-token="<your-widget-token>" data-position="bottom-right" async></script>',
  '  <noscript>Enable JavaScript to chat with us.</noscript>',
  '',
].join('\n')
const CARD = { title: 'Embed the widget on your site', language: 'html', code: CODE }

async function open(page: Page, card: typeof CARD = CARD) {
  const t = token()
  const thread = [
    { id: 'u1', role: 'user', content: 'How do I embed the widget?' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Paste this before the closing body tag.',
      toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'show_code_snippet', arguments: JSON.stringify(card) } }],
    },
    { id: 't1', role: 'tool', toolCallId: 'call-1', content: JSON.stringify({ ok: true, data: card }) },
  ]
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'])
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    `al_chat:${t}`,
    JSON.stringify({ v: 1, savedAt: Date.now(), messages: thread }),
  ])
  const chat = await openEmbeddedWidget(page, t)
  await expect(chat.getByRole('region', { name: card.title, exact: true })).toBeVisible()
  return chat
}

async function scrollsInsideOnly(chat: Frame) {
  const pre = chat.getByRole('region', { name: `${CARD.title}, code`, exact: true })
  const [scrollWidth, clientWidth] = await pre.evaluate((el) => [el.scrollWidth, el.clientWidth])
  expect(scrollWidth).toBeGreaterThan(clientWidth)
  const card = (await chat.getByRole('region', { name: CARD.title, exact: true }).boundingBox())!
  const box = (await pre.boundingBox())!
  expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width + 0.5)
  expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  const thread = chat.getByTestId('chat-thread')
  expect(await thread.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
}

test.describe('code snippet on a phone', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('scrolls a long line inside the box only, and Copy copies the exact code then resets', async ({ page }) => {
    const chat = await open(page)
    await scrollsInsideOnly(chat)
    const copy = chat.getByRole('button', { name: 'Copy code' })
    expect((await copy.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    await copy.tap()
    await expect(copy).toHaveText('Copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE)
    await expect(chat.getByText('Code copied')).toBeAttached()
    await expect(copy).toHaveText('Copy', { timeout: 5_000 })
    await page.screenshot({ path: 'test-results/widget-code-snippet-375.png' })
  })
})

test.describe('code snippet header on a phone', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('a long title and a long language label stay inside the card, and the title stays easy to read', async ({ page }) => {
    const card = { title: 'Configure the reverse proxy in front of the self-hosted server for production', language: 'nginx-configuration', code: CODE }
    const chat = await open(page, card)
    const region = chat.getByRole('region', { name: card.title, exact: true })
    const cardBox = (await region.boundingBox())!
    for (const el of [chat.getByRole('heading', { name: card.title }), chat.getByText(card.language), chat.getByRole('button', { name: 'Copy code' })]) {
      const box = (await el.boundingBox())!
      expect(box.x + box.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5)
    }
    // The title keeps a readable width rather than being squeezed to a sliver.
    expect((await chat.getByRole('heading', { name: card.title }).boundingBox())!.width).toBeGreaterThan(100)
    expect(await chat.getByTestId('chat-thread').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/widget-code-snippet-375-long.png' })
  })
})

test.describe('code snippet with a keyboard', () => {
  test.use({ viewport: { width: 380, height: 640 } })

  test('Enter on Copy copies the code, and the code box takes focus so arrow keys scroll it', async ({ page }) => {
    const chat = await open(page)
    await scrollsInsideOnly(chat)
    const copy = chat.getByRole('button', { name: 'Copy code' })
    await copy.focus()
    await page.keyboard.press('Enter')
    await expect(copy).toHaveText('Copied')
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(CODE)

    await page.keyboard.press('Tab')
    const pre = chat.getByRole('region', { name: `${CARD.title}, code`, exact: true })
    await expect(pre).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => pre.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
    await page.screenshot({ path: 'test-results/widget-code-snippet-380.png' })
  })
})
