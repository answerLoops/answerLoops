import { randomUUID } from 'crypto'
import path from 'path'
import { test, type APIRequestContext, type Frame, type Page } from '@playwright/test'

export const FIXTURES_DIR = path.join(__dirname, 'fixtures')

const BOT_SECRET = 'test-bot-secret'
export const BOT_AUTH = { Authorization: `Bearer ${BOT_SECRET}` }

interface IngestOpts {
  content: string
  messageId?: string
  authorName?: string
  authorId?: string
  channelId?: string
  threadId?: string
  platform?: 'discord' | 'slack'
}

/** POST /api/ingest as the bot would, returning the created ticket id. */
export async function ingest(request: APIRequestContext, opts: IngestOpts): Promise<number> {
  const messageId = opts.messageId ?? `msg-${randomUUID()}`
  const res = await request.post('/api/ingest', {
    headers: BOT_AUTH,
    data: {
      message_id: messageId,
      content: opts.content,
      author_id: opts.authorId ?? 'author-1',
      author_name: opts.authorName ?? 'tester',
      channel_id: opts.channelId ?? 'channel-1',
      ...(opts.threadId ? { thread_id: opts.threadId } : {}),
      ...(opts.platform ? { platform: opts.platform } : {}),
    },
  })
  if (!res.ok()) throw new Error(`ingest failed: ${res.status()} ${await res.text()}`)
  return ((await res.json()) as { ticket_id: number }).ticket_id
}

/**
 * The Discord message id the mock posts an AI answer under. Mirrors the mock in
 * lib/discord/send.ts (keyed on the channel), so a test that ingests with a
 * known channel knows the answer's message id without reading the database.
 */
export function answerMessageId(channelId: string): string {
  return `mock-msg-${channelId}`
}

/** Poll until `predicate` returns truthy or the timeout elapses. */
// The falsy sentinel means "not ready, keep polling" and is never returned —
// the loop only resolves on a truthy value. Keeping it out of `T` is what lets
// callers use the result directly instead of re-narrowing a `T | false`.
export async function waitFor<T>(
  fn: () => T | false | null | undefined | Promise<T | false | null | undefined>,
  { timeout = 15_000, interval = 150 }: { timeout?: number; interval?: number } = {}
): Promise<T> {
  const deadline = Date.now() + timeout
  for (;;) {
    const v = await fn()
    if (v) return v
    if (Date.now() > deadline) throw new Error('waitFor: timed out')
    await new Promise((r) => setTimeout(r, interval))
  }
}

interface TicketResponse {
  ticket: Record<string, unknown>
  assessment: Record<string, unknown> | null
}

async function fetchTicket(request: APIRequestContext, ticketId: number): Promise<TicketResponse | null> {
  const res = await request.get(`/api/tickets/${ticketId}`)
  if (!res.ok()) return null
  return (await res.json()) as TicketResponse
}

/** GET a ticket via the API (reads through the server's own db connection). */
export async function getTicket(
  request: APIRequestContext,
  ticketId: number
): Promise<Record<string, unknown> | null> {
  return (await fetchTicket(request, ticketId))?.ticket ?? null
}

/** The API uses the internal ID. Dashboard routes use the workspace ticket number. */
export async function ticketDetailPath(request: APIRequestContext, ticketId: number): Promise<string> {
  const number = (await getTicket(request, ticketId))?.org_ticket_number
  if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) {
    throw new Error(`No workspace ticket number returned for ticket ID ${ticketId}`)
  }
  return `/tickets/${number}`
}

/**
 * Block until the ingest pipeline's background work finishes. Polls through the
 * API (the server reads its own db connection); the app runs in a separate
 * process so we never read the SQLite file directly from the test runner.
 *
 * Waits for the assessment, which the agent saves at the end of the pipeline —
 * a later signal than ai_draft_status flipping off 'pending', so the ticket
 * detail page is guaranteed to have its confidence panel by the time we look.
 */
export async function waitForPipeline(
  request: APIRequestContext,
  ticketId: number
): Promise<Record<string, unknown>> {
  return waitFor(async () => (await fetchTicket(request, ticketId))?.assessment ?? false)
}

/** Poll a ticket field through the API until it matches. */
export async function waitForTicketField(
  request: APIRequestContext,
  ticketId: number,
  field: string,
  value: unknown
): Promise<void> {
  await waitFor(async () => {
    const t = await getTicket(request, ticketId)
    return t != null && t[field] === value
  })
}

// ---------------------------------------------------------------------------
// Discord API mock helpers
// ---------------------------------------------------------------------------

// Mirrors the MOCK_EXTERNALS mock in app/api/discord/guilds/route.ts. Kept in
// sync manually rather than imported from there — these constants describe
// what the test expects to see, that route describes what it returns, and a
// shared import would hide a drift between the two behind a green test
// instead of surfacing it as a mismatch.
export const MOCK_GUILD = { id: 'guild-1', name: 'Test Server' }
export const MOCK_CHANNELS = [
  { id: 'ch-general', name: 'general', type: 0 },
  { id: 'ch-support', name: 'support', type: 0 },
]

// ---------------------------------------------------------------------------
// KB source helpers
// ---------------------------------------------------------------------------

interface KBSourceResponse {
  id: number
  filename: string
  file_type: string
  size_bytes: number
  chunk_count: number
}

export async function listKBSources(request: APIRequestContext): Promise<KBSourceResponse[]> {
  const all: KBSourceResponse[] = []
  let cursor: string | null = null
  do {
    const qs: string = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100'
    const res = await request.get(`/api/kb/sources${qs}`)
    if (!res.ok()) throw new Error(`listKBSources failed: ${res.status()}`)
    const body = (await res.json()) as { sources: KBSourceResponse[]; nextCursor: string | null }
    all.push(...body.sources)
    cursor = body.nextCursor
  } while (cursor)
  return all
}

/** Every published article in the workspace, read page by page from GET /api/kb. */
export async function listAllKbArticles<T = { id: number; question: string; answer: string }>(request: APIRequestContext): Promise<T[]> {
  const all: T[] = []
  let cursor: string | null = null
  do {
    const qs: string = cursor ? `?limit=100&cursor=${encodeURIComponent(cursor)}` : '?limit=100'
    const res = await request.get(`/api/kb${qs}`)
    if (!res.ok()) throw new Error(`listAllKbArticles failed: ${res.status()}`)
    const body = (await res.json()) as { articles: T[]; nextCursor: string | null }
    all.push(...body.articles)
    cursor = body.nextCursor
  } while (cursor)
  return all
}

export async function uploadFile(
  request: APIRequestContext,
  filename: string,
  mimeType: string,
  buffer: Buffer
): Promise<{ created: number; sourceId: number; filename: string }> {
  const res = await request.post('/api/kb/upload', {
    multipart: { file: { name: filename, mimeType, buffer } },
  })
  if (!res.ok()) throw new Error(`uploadFile failed: ${res.status()} ${await res.text()}`)
  return (await res.json()) as { created: number; sourceId: number; filename: string }
}

// ---------------------------------------------------------------------------
// Embedded chat widget
// ---------------------------------------------------------------------------

/** A customer page on a domain the specs list under the widget's allowed domains. */
export const CUSTOMER_PAGE = 'https://customer.example/help'

const EMBED_FRAME_ID = 'answerloops-chat'

/**
 * Open the chat panel the way a visitor sees it: inside an iframe on a
 * customer's page, rather than as a top-level page. The widget page only
 * renders on a listed domain as an iframe load (lib/widget/fetch-metadata.ts),
 * and it reads the embedding site from the iframe request's Referer
 * (lib/widget/origin.ts), so the browser itself has to make that request from
 * a customer page for either check to see what a production embed sends.
 *
 * The customer page is served by the test through `page.route` at
 * `customerUrl` and holds one full-window iframe pointing straight at the app
 * under test, so the browser sets `Sec-Fetch-Dest: iframe` and the panel's
 * own API calls are same-origin, as in production. Two settings make up for
 * the app running on http://localhost here instead of a public https host:
 *
 * - The iframe uses `referrerpolicy="origin"`. In production both pages are
 *   https and the browser's default policy sends the customer page's origin;
 *   here the default would send nothing, because leaving an https page for an
 *   http one is a downgrade. "origin" sends that same value.
 * - The browser is granted local network access. A public page
 *   loading a localhost iframe is otherwise blocked by the browser, which a
 *   real embed never runs into because the app is not on the visitor's own
 *   network.
 *
 * The iframe fills the window, so the test's viewport sizes the chat exactly
 * as it would size a top-level page. Keyboard, mouse, screenshots, routes and
 * clipboard stay on `page`; anything that looks inside the chat uses the
 * returned frame. After `page.reload()`, call `embeddedWidgetFrame` for the
 * new frame.
 */
export async function openEmbeddedWidget(
  page: Page,
  token: string,
  { customerUrl = CUSTOMER_PAGE }: { customerUrl?: string } = {}
): Promise<Frame> {
  const baseURL = test.info().project.use.baseURL
  if (!baseURL) throw new Error('openEmbeddedWidget needs a baseURL in playwright.config.ts')
  const customer = new URL(customerUrl)
  const widgetUrl = `${baseURL}/widget/${token}`
  // Granted for every origin rather than just the customer's: a grant scoped to
  // one origin replaces, for that origin, the permissions a spec granted to all
  // (such as clipboard access), instead of adding to them.
  await page.context().grantPermissions(['local-network-access'])
  await page.route(`${customer.origin}/**`, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname !== customer.pathname) return route.fulfill({ status: 404, body: '' })
    return route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Help</title><style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100vw;height:100vh;border:0}</style></head><body><iframe id="${EMBED_FRAME_ID}" title="Support chat" allow="clipboard-write" referrerpolicy="origin" src="${widgetUrl}"></iframe></body></html>`,
    })
  })
  await page.goto(customerUrl)
  return embeddedWidgetFrame(page)
}

/** The chat panel frame on a customer page opened with openEmbeddedWidget. */
export async function embeddedWidgetFrame(page: Page): Promise<Frame> {
  const iframe = await page.waitForSelector(`#${EMBED_FRAME_ID}`)
  const frame = await iframe.contentFrame()
  if (!frame) throw new Error('The chat iframe has no frame')
  await frame.waitForLoadState('load')
  return frame
}
