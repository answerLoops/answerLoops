import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Frame, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { openEmbeddedWidget } from './helpers'

// The table and diagram cards, and a Markdown table in a reply, in a real
// browser on a 375px touch phone: drawn from a saved conversation that holds
// the tool calls and their results, loaded inside an iframe on a customer page
// as an embed is. Nothing may scroll the panel sideways, the diagram must be
// drawn (not left as a placeholder or the fallback list), and scrolling past
// the end of the conversation must not move the chat page.

// Its own client address, so its page loads count against their own limit.
test.use({ extraHTTPHeaders: { 'cf-connecting-ip': '203.0.113.29' } })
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

const TABLE = {
  title: 'Integrations',
  columns: ['Category', 'Integrations', 'What they are for'],
  rows: [
    ['Chat and community', 'Discord, Slack, Google Chat, Telegram, Circle', 'Answer in servers, channels, spaces, groups and communities'],
    ['Forums', 'Discourse', 'Reply to forum topics'],
    ['Website and email', 'Website widget, Email', 'Embed chat on a site or turn support email into tickets'],
    ['Knowledge sources', 'GitHub, Notion', 'Teach the assistant from your docs'],
  ],
}

const DIAGRAM = {
  title: 'How the knowledge base fits together',
  nodes: [
    { id: 'sources', label: 'Sources (GitHub, Notion, URLs)' },
    { id: 'articles', label: 'Articles' },
    { id: 'answers', label: 'Generated answers' },
    { id: 'review', label: 'Review queue' },
  ],
  edges: [
    { from: 'sources', to: 'articles', label: 'imported as' },
    { from: 'articles', to: 'answers', label: 'ground' },
    { from: 'answers', to: 'review', label: 'unanswered questions' },
  ],
}

const MARKDOWN_TABLE = [
  'Here they are:',
  '',
  '| Category | Integrations | What they are for |',
  '|---|---|---|',
  '| Chat and community | Discord, Slack, Google Chat, Telegram, Circle | Answer in servers, channels, spaces, groups and communities |',
  '| AI agent access | MCP server | Let an AI agent use your knowledge |',
].join('\n')

async function open(page: Page): Promise<Frame> {
  const t = token()
  const thread = [
    { id: 'u1', role: 'user', content: 'Can you give me a chart of integrations you support?' },
    {
      id: 'a1',
      role: 'assistant',
      content: 'Here is an overview.',
      toolCalls: [{ id: 'call-table', type: 'function', function: { name: 'show_table', arguments: JSON.stringify(TABLE) } }],
    },
    { id: 't1', role: 'tool', toolCallId: 'call-table', content: JSON.stringify({ ok: true, data: TABLE }) },
    { id: 'u2', role: 'user', content: 'Can you draw a chart of the KB?' },
    {
      id: 'a2',
      role: 'assistant',
      content: 'Here is how it fits together.',
      toolCalls: [{ id: 'call-diagram', type: 'function', function: { name: 'show_diagram', arguments: JSON.stringify(DIAGRAM) } }],
    },
    { id: 't2', role: 'tool', toolCallId: 'call-diagram', content: JSON.stringify({ ok: true, data: DIAGRAM }) },
    { id: 'u3', role: 'user', content: 'And as a plain table?' },
    { id: 'a3', role: 'assistant', content: MARKDOWN_TABLE },
  ]
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [
    `al_chat:${t}`,
    JSON.stringify({ v: 1, savedAt: Date.now(), messages: thread }),
  ])
  return openEmbeddedWidget(page, t)
}

async function insideBox(chat: Frame, inner: string, outer: string) {
  const o = (await chat.locator(outer).first().boundingBox())!
  for (const box of await chat.locator(inner).all()) {
    const b = (await box.boundingBox())!
    expect(b.x).toBeGreaterThanOrEqual(o.x - 0.5)
    expect(b.x + b.width).toBeLessThanOrEqual(o.x + o.width + 0.5)
  }
}

test.describe('table and diagram cards on a touch phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true })

  test('draws the table card as stacked rows that fit the card', async ({ page }) => {
    const chat = await open(page)
    const card = chat.getByRole('region', { name: 'Integrations' })
    await expect(card).toBeVisible()
    const rows = card.getByRole('heading', { level: 4 })
    await expect(rows).toHaveCount(TABLE.rows.length)
    await expect(rows.first()).toContainText('Chat and community')
    await expect(card.getByText('Discourse', { exact: true })).toBeVisible()
    await insideBox(chat, 'section[aria-label="Integrations"] li', 'section[aria-label="Integrations"]')
    expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await card.screenshot({ path: 'test-results/widget-table-card-375.png' })
  })

  test('draws the diagram, inside its card, with the connections for screen readers', async ({ page }) => {
    const chat = await open(page)
    const card = chat.getByTestId('diagram-card')
    await card.scrollIntoViewIfNeeded()
    const svg = card.locator('[data-testid="diagram-drawing"] svg')
    await expect(svg).toBeVisible({ timeout: 15_000 })
    await expect(card.getByTestId('diagram-fallback')).toHaveCount(0)
    // Every box label is drawn. Mermaid splits a label into one piece per line
    // and word, so the drawing's text is compared with spaces removed.
    const drawn = (await svg.evaluate((el) => el.textContent ?? '')).replace(/\s+/g, '')
    for (const node of DIAGRAM.nodes) expect(drawn).toContain(node.label.replace(/\s+/g, ''))
    const cardBox = (await card.boundingBox())!
    const svgBox = (await svg.boundingBox())!
    expect(svgBox.x).toBeGreaterThanOrEqual(cardBox.x - 0.5)
    expect(svgBox.x + svgBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 0.5)
    await expect(card.locator('ul.sr-only li')).toHaveCount(DIAGRAM.edges.length)
    expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await card.screenshot({ path: 'test-results/widget-diagram-card-375.png' })
  })

  test('shows a Markdown table in a reply as a table that scrolls inside the reply, not as pipes', async ({ page }) => {
    const chat = await open(page)
    const box = chat.getByTestId('reply-table')
    await box.scrollIntoViewIfNeeded()
    await expect(box.locator('th')).toHaveCount(3)
    await expect(box.locator('tbody tr')).toHaveCount(2)
    await expect(chat.getByText('|---|')).toHaveCount(0)
    // The table may be wider than the bubble, but only its own box scrolls.
    expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await box.screenshot({ path: 'test-results/widget-reply-table-375.png' })
  })
})

test.describe('scrolling past the end of the conversation', () => {
  test.use({ viewport: { width: 380, height: 700 } })

  test('stays in the conversation and never moves the chat page', async ({ page }) => {
    const chat = await open(page)
    const thread = chat.getByTestId('chat-thread')
    await expect(thread).toBeVisible()
    expect(await thread.evaluate((el) => getComputedStyle(el).overscrollBehaviorY)).toBe('contain')
    expect(await chat.evaluate(() => getComputedStyle(document.documentElement).overscrollBehaviorY)).toBe('none')
    const box = (await thread.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 2000)
    expect(await chat.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0)
    // The question box is still at the bottom of the panel.
    const question = (await chat.getByRole('textbox').last().boundingBox())!
    expect(question.y + question.height).toBeGreaterThan(700 - 120)
  })
})
