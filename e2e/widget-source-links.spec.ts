import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Frame, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { openEmbeddedWidget } from './helpers'

// Source links under widget replies (#668) in a real browser, drawn from a
// saved conversation whose reply carries the Sources links: shown while the
// owner's switch is on, gone as soon as it is off, links opening in a new tab,
// and the row wrapping at phone width without sideways scrolling.
// Loaded inside an iframe on a customer page, as an embed is.

// This file loads the widget from its own client address (the e2e server reads
// it from cf-connecting-ip), so its page loads count against its own
// per-address load limit and never use up the one the other widget specs share.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.26' } })

const sql = postgres(process.env.DATABASE_URL!, { max: 1 })
let previous: { widget_allowed_origins: string | null; widget_lead_capture_mode: string; widget_source_links_enabled: boolean | null } | null = null

test.beforeAll(async () => {
  const [row] = await sql`select widget_allowed_origins, widget_lead_capture_mode, widget_source_links_enabled from orgs where id = ${DEFAULT_ORG_ID}`
  previous = row as typeof previous
  await sql`update orgs set widget_allowed_origins = 'customer.example', widget_lead_capture_mode = 'off' where id = ${DEFAULT_ORG_ID}`
})

test.afterAll(async () => {
  if (previous) {
    await sql`update orgs set widget_allowed_origins = ${previous.widget_allowed_origins}, widget_lead_capture_mode = ${previous.widget_lead_capture_mode}, widget_source_links_enabled = ${previous.widget_source_links_enabled} where id = ${DEFAULT_ORG_ID}`
  }
  await sql.end()
})

async function setSourceLinks(on: boolean) {
  await sql`update orgs set widget_source_links_enabled = ${on ? true : null} where id = ${DEFAULT_ORG_ID}`
}

function token(): string {
  return (JSON.parse(fs.readFileSync(WIDGET_TOKEN_FILE, 'utf-8')) as { token: string }).token
}

const LINKS = [
  { title: 'Reset your password', url: 'https://docs.acme.test/account/reset-password' },
  { title: 'Sign-in › Two-factor authentication and recovery codes for your account', url: 'https://docs.acme.test/sign-in/two-factor' },
  { title: 'Account security', url: 'https://docs.acme.test/security' },
]
const REPLY = 'Use the reset link on the sign-in page, then check your email.'

async function open(page: Page, links = LINKS) {
  const t = token()
  const thread = [
    { id: 'u1', role: 'user', content: 'How do I reset my password?' },
    {
      id: 'a1',
      role: 'assistant',
      content: REPLY,
      toolCalls: [{ id: 'sources-1', type: 'function', function: { name: 'show_sources', arguments: '{}' } }],
    },
    { id: 't1', role: 'tool', toolCallId: 'sources-1', content: JSON.stringify({ ok: true, data: { links } }) },
  ]
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    `al_chat:${t}`,
    JSON.stringify({ v: 1, savedAt: Date.now(), messages: thread }),
  ])
  const chat = await openEmbeddedWidget(page, t)
  await expect(chat.getByText(REPLY)).toBeVisible()
  return chat
}

const sources = (chat: Frame) => chat.getByRole('navigation', { name: 'Sources' })

test.describe('source links on a phone', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('shows the links under the reply, wrapping without sideways scrolling, in the brand color', async ({ page }) => {
    await setSourceLinks(true)
    const chat = await open(page)
    const row = sources(chat)
    await expect(row).toBeVisible()
    const links = row.getByRole('link')
    await expect(links).toHaveCount(3)
    for (let i = 0; i < LINKS.length; i++) {
      await expect(links.nth(i)).toHaveAttribute('href', LINKS[i].url)
      await expect(links.nth(i)).toHaveAttribute('target', '_blank')
    }
    // Under the reply, not beside it.
    const bubble = (await chat.getByText(REPLY).boundingBox())!
    const rowBox = (await row.boundingBox())!
    expect(rowBox.y).toBeGreaterThanOrEqual(bubble.y + bubble.height - 1)
    // Wraps inside the thread.
    const thread = chat.getByTestId('chat-thread')
    expect(await thread.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    const threadBox = (await thread.boundingBox())!
    expect(rowBox.x + rowBox.width).toBeLessThanOrEqual(threadBox.x + threadBox.width + 0.5)

    const [linkColor, brandLink] = await links.first().evaluate((el) => {
      const probe = document.createElement('span')
      probe.style.color = 'var(--color-brand-link)'
      document.body.append(probe)
      const brand = getComputedStyle(probe).color
      probe.remove()
      return [getComputedStyle(el).color, brand]
    })
    expect(linkColor).toBe(brandLink)
    // Each link is at least 24px tall to tap.
    for (let i = 0; i < LINKS.length; i++) expect((await links.nth(i).boundingBox())!.height).toBeGreaterThanOrEqual(24)
    await page.screenshot({ path: 'test-results/widget-source-links-375.png' })
  })

  test('breaks a title with no spaces to fit instead of pushing the chat sideways', async ({ page }) => {
    await setSourceLinks(true)
    const slug = 'getting-started-with-the-widget-embed-api-reference-and-every-option'
    const chat = await open(page, [{ title: slug, url: 'https://docs.acme.test/slug' }])
    const link = sources(chat).getByRole('link')
    await expect(link).toBeVisible()
    const thread = chat.getByTestId('chat-thread')
    expect(await thread.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    const threadBox = (await thread.boundingBox())!
    const linkBox = (await link.boundingBox())!
    expect(linkBox.x + linkBox.width).toBeLessThanOrEqual(threadBox.x + threadBox.width + 0.5)
  })

  test('opens a link in a new tab', async ({ page, context }) => {
    await setSourceLinks(true)
    // The test pages do not exist; the new tab only has to open at the right address.
    await context.route('https://docs.acme.test/**', (route) => route.fulfill({ status: 200, body: 'docs' }))
    const chat = await open(page)
    const [popup] = await Promise.all([context.waitForEvent('page'), sources(chat).getByRole('link').first().tap()])
    await expect.poll(() => popup.url()).toBe(LINKS[0].url)
  })
})

test.describe('source links switched off', () => {
  test('hides the row, even on a saved reply that carries links', async ({ page }) => {
    await setSourceLinks(false)
    const chat = await open(page)
    await expect(sources(chat)).toHaveCount(0)
  })
})
