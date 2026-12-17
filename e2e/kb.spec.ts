import { test, expect } from '@playwright/test'
import type { Page, APIRequestContext } from '@playwright/test'
import { ingest, waitForPipeline, waitForTicketField, waitFor, ticketDetailPath, listAllKbArticles } from './helpers'

interface KBArticle {
  id: number
  question: string
  answer: string
  source_ticket_id: number | null
  score?: number
}

/**
 * Ingest a question, let the pipeline answer, resolve it, and promote to KB.
 * Returns once the promoted article exists, with the ticket id and that article.
 */
async function promotedTicket(page: Page, request: APIRequestContext): Promise<{ ticketId: number; article: KBArticle }> {
  const ticketId = await ingest(request, { content: 'How do I configure the client connection?' })
  await waitForPipeline(request, ticketId)
  const ticketPath = await ticketDetailPath(request, ticketId)

  // Resolve via the status form.
  await page.goto(ticketPath)
  const statusForm = page.locator('form:has(select[name="status"])')
  await statusForm.locator('select[name="status"]').selectOption('resolved')
  await statusForm.getByRole('button', { name: 'Update status' }).click()
  await expect(page.getByText(/open → resolved/)).toBeVisible()

  // Reload so the page renders the KB section (only shown for resolved tickets).
  await waitForTicketField(request, ticketId, 'status', 'resolved')
  await page.goto(ticketPath)
  await page.getByRole('button', { name: 'Promote to KB' }).click()

  // Wait for this ticket's own article, so the caller never navigates away
  // while the promote request is still running.
  const article = await waitFor(async () => {
    const all = await listAllKbArticles<KBArticle>(request)
    return all.find((a) => a.source_ticket_id === ticketId) ?? false
  })

  return { ticketId, article }
}

test.describe('knowledge base', () => {
  test('promote a resolved ticket, then find it by list and search', async ({ request, page }) => {
    // The article shows up in the KB list, linked to its source ticket.
    const { article: listed } = await promotedTicket(page, request)
    expect(listed.question).toContain('configure')

    // And semantic search surfaces it for a related query. Tests in this file
    // promote tickets with identical text, and search returns each exact article
    // once (the best-ranked copy), so match on the text, not on which ticket's
    // copy came back.
    const { results } = (await request
      .get(`/api/kb/search?q=${encodeURIComponent('how do I configure the client')}`)
      .then((r) => r.json())) as { results: KBArticle[]; degraded: boolean }
    expect(results.some((a) => a.question === listed.question && a.answer === listed.answer)).toBe(true)
    const copies = results.filter((a) => a.question === listed.question && a.answer === listed.answer)
    expect(copies).toHaveLength(1)
  })

  test('search returns nothing for a blank query', async ({ request }) => {
    const res = await request.get('/api/kb/search?q=')
    expect(await res.json()).toEqual({ results: [], degraded: false })
  })

  test('the KB page renders promoted articles', async ({ request, page }) => {
    const { article } = await promotedTicket(page, request)

    // Every test in this file promotes the same text, so look for this
    // article's own row. The link opens it even when it is past the first page.
    await page.goto(`/kb#article-${article.id}`)
    await expect(page.getByRole('heading', { name: 'Knowledge Base' })).toBeVisible()
    const row = page.locator(`#article-${article.id}`)
    await expect(row).toBeVisible()
    await expect(row.getByText(/configure the client/i).first()).toBeVisible()
  })
})
