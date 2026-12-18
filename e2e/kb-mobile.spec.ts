import { test, expect, type Locator, type Page, type TestInfo } from '@playwright/test'

// The Knowledge Base page at a 375px phone width. Every API response the page
// reads is supplied by the test, so each list state renders the same way on
// every run without needing articles or sources in the database.

const WIDTH = 375

const longWord = 'Configuring-single-sign-on-with-an-identity-provider-that-uses-unusually-long-hostnames'

function article(id: number, extra: Record<string, unknown> = {}) {
  return {
    id,
    question: `Article ${id}: how do I ${longWord} ${longWord}?`,
    answer: `Answer ${id}. ${longWord}-${longWord}`,
    source_ticket_id: null,
    source_ticket_number: null,
    source_id: null,
    source_page: null,
    published: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
    can_view_answers: false,
    can_supersede: true,
    review: { state: 'current', at: null, by_name: null, note: null, replacement: null },
    ...extra,
  }
}

function articles(from: number, count: number) {
  return Array.from({ length: count }, (_, i) => article(from + i))
}

function source(id: number) {
  return {
    id,
    org_id: 1,
    filename: `${longWord}-${longWord}-${id}.pdf`,
    file_type: 'pdf',
    size_bytes: 123_456,
    chunk_count: 12,
    published: 1,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  }
}

function sources(from: number, count: number) {
  return Array.from({ length: count }, (_, i) => source(from + i))
}

const emptySources = { sources: [], nextCursor: null, totals: { sources: 0, chunks: 0 } }

/** Serves the article list: `first` for a request without a cursor, `later` for any request with one. */
async function routeArticles(
  page: Page,
  first: { status?: number; body: unknown },
  later?: (cursor: string) => { status?: number; body: unknown }
) {
  await page.route(
    (url) => url.pathname === '/api/kb',
    (route) => {
      const cursor = new URL(route.request().url()).searchParams.get('cursor')
      const reply = cursor && later ? later(cursor) : first
      return route.fulfill({ status: reply.status ?? 200, json: reply.body })
    }
  )
}

async function routeSources(page: Page, first: unknown, later?: (cursor: string) => { status?: number; body: unknown }) {
  await page.route(
    (url) => url.pathname === '/api/kb/sources',
    (route) => {
      const cursor = new URL(route.request().url()).searchParams.get('cursor')
      if (cursor && later) {
        const reply = later(cursor)
        return route.fulfill({ status: reply.status ?? 200, json: reply.body })
      }
      return route.fulfill({ json: first })
    }
  )
}

async function open(page: Page) {
  await page.setViewportSize({ width: WIDTH, height: 812 })
  await page.goto('/kb')
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

async function expectWithinViewport(locator: Locator) {
  const box = await locator.boundingBox()
  expect(box, 'element has a box').not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(WIDTH)
}

/** Optional: set KB_MOBILE_SHOTS=1 to write screenshots under Playwright's per-run output folder. */
async function shot(page: Page, info: TestInfo, state: string) {
  if (!process.env.KB_MOBILE_SHOTS) return
  await page.screenshot({ path: info.outputPath(`${state}.png`), fullPage: true })
}

test.describe('knowledge base at 375px', () => {
  test('Load more appends the next page of articles', async ({ page }, info) => {
    await routeSources(page, emptySources)
    await routeArticles(
      page,
      { body: { articles: articles(1, 50), nextCursor: 'page-2', counts: { all: 230, needs_review: 0, superseded: 0 } } },
      () => ({ body: { articles: articles(51, 50), nextCursor: null } })
    )
    await open(page)

    const loadMore = page.getByRole('button', { name: 'Load more' })
    await expect(loadMore).toBeVisible()
    await expect(page.getByText('50 of 230 articles')).toBeVisible()
    await expect(page.locator('li[id^="article-"]')).toHaveCount(50)
    const box = await loadMore.boundingBox()
    // Full width: only the page padding is left on each side.
    expect(box!.width).toBeGreaterThanOrEqual(WIDTH - 2 * 24)
    await expectWithinViewport(loadMore)
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'articles-first-page')

    await loadMore.click()
    await expect(page.locator('li[id^="article-"]')).toHaveCount(100)
    await expect(page.getByRole('button', { name: 'Load more' })).toBeHidden()
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'articles-second-page')
  })

  test('select all then Delete selected shows a confirmation that fits', async ({ page }, info) => {
    await routeSources(page, emptySources)
    await routeArticles(page, {
      body: { articles: articles(1, 100), nextCursor: null, counts: { all: 100, needs_review: 0, superseded: 0 } },
    })
    await open(page)

    await expect(page.locator('li[id^="article-"]')).toHaveCount(100)
    await page.getByRole('checkbox', { name: /articles/ }).first().check()
    await expect(page.getByText('100 of 100 selected')).toBeVisible()
    await page.getByRole('button', { name: 'Delete selected' }).click()

    const question = page.getByText('Delete 100 articles?')
    const confirm = page.getByRole('button', { name: 'Confirm' })
    const cancel = page.getByRole('button', { name: 'Cancel' })
    for (const el of [question, confirm, cancel]) {
      await expect(el).toBeVisible()
      await expectWithinViewport(el)
    }
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'articles-delete-confirm')
  })

  test('a failed list load shows a wrapping error', async ({ page }, info) => {
    await routeSources(page, emptySources)
    await routeArticles(page, { status: 500, body: { error: 'Internal server error' } })
    await open(page)

    const alert = page.getByRole('alert').filter({ hasText: 'Could not load articles. Try again.' })
    await expect(alert).toBeVisible()
    await expectWithinViewport(alert)
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'articles-load-error')
  })

  test('sources list pages with Load more and reports a failed page', async ({ page }, info) => {
    await routeArticles(page, { body: { articles: [], nextCursor: null, counts: { all: 0, needs_review: 0, superseded: 0 } } })
    let fail = true
    await routeSources(
      page,
      { sources: sources(1, 50), nextCursor: 'src-2', totals: { sources: 120, chunks: 1440 } },
      () => (fail ? { status: 500, body: { error: 'Internal server error' } } : { body: { sources: sources(51, 50), nextCursor: null } })
    )
    await open(page)

    const loadMore = page.getByRole('button', { name: 'Load more' })
    await expect(loadMore).toBeVisible()
    await expect(page.getByRole('checkbox', { name: /^Select .*\.pdf$/ })).toHaveCount(50)
    await expectWithinViewport(loadMore)
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'sources-first-page')

    await loadMore.click()
    const alert = page.getByRole('alert').filter({ hasText: 'Could not load more sources. Try again.' })
    await expect(alert).toBeVisible()
    await expectWithinViewport(alert)
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'sources-load-more-error')

    fail = false
    await loadMore.click()
    await expect(page.getByRole('checkbox', { name: /^Select .*\.pdf$/ })).toHaveCount(100)
    await expect(alert).toBeHidden()
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'sources-second-page')
  })

  test('the replacement picker results fit the screen', async ({ page }, info) => {
    await routeSources(page, emptySources)
    await routeArticles(page, {
      body: { articles: articles(1, 3), nextCursor: null, counts: { all: 3, needs_review: 0, superseded: 0 } },
    })
    await page.route(
      (url) => url.pathname === '/api/kb/titles',
      (route) =>
        route.fulfill({
          json: {
            titles: Array.from({ length: 8 }, (_, i) => ({
              id: 100 + i,
              question: `Replacement ${i}: ${longWord} ${longWord} ${longWord}`,
            })),
          },
        })
    )
    await open(page)

    const card = page.locator('#article-1')
    await card.getByRole('button', { name: 'Mark as superseded' }).click()
    const input = card.getByLabel('Search for the replacement article')
    await input.fill('replacement')

    const results = card.getByRole('list', { name: 'Matching articles' })
    await expect(results).toBeVisible()
    await expect(results.getByRole('button')).toHaveCount(8)
    await expectWithinViewport(input)
    await expectWithinViewport(results)
    await expectNoSidewaysScroll(page)
    await shot(page, info, 'replacement-picker')
  })
})
