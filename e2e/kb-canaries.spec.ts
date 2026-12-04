import { randomUUID } from 'crypto'
import { test, expect, type Page } from '@playwright/test'
import { uploadFile } from './helpers'

// Canary questions tab on the KB page: an owner adds a question with the
// phrases its answer must and must not include, edits it, and deletes it. The
// same flow runs at a 375px phone width, where nothing may scroll sideways.
// The owner can also hold automatic replies while a canary fails, and pin an
// article's question as a canary straight from the article list.

const QUESTION = 'How long do refunds take for annual plans bought through a reseller?'
const HOLD_LABEL = 'Hold automatic replies while a canary question is failing'

async function setHold(page: Page, on: boolean) {
  await page.request.patch('/api/kb/canaries/settings', { data: { holdAutoReplies: on } })
}

/** One article with a title no other run uses, so the pinned question is known. */
async function uploadArticle(page: Page): Promise<{ title: string; sourceId: number }> {
  const title = `What does the canary pin test ${randomUUID().slice(0, 8)} cover?`
  const body = `# ${title}\n\nIt covers opening the canary form from an article, already filled in with this question.\n`
  const { sourceId } = await uploadFile(page.request, 'canary-pin.md', 'text/markdown', Buffer.from(body))
  return { title, sourceId }
}

async function removeAllCanaries(page: Page) {
  const res = await page.request.get('/api/kb/canaries')
  if (!res.ok()) return
  const body = (await res.json()) as { canaries: { id: number }[] }
  for (const c of body.canaries) await page.request.delete(`/api/kb/canaries/${c.id}`)
}

async function addCanary(page: Page) {
  await page.goto('/kb?tab=canaries')
  await expect(page.getByRole('tab', { name: /canary questions/i })).toHaveAttribute('aria-selected', 'true')
  await expect(page.getByText('No canary questions yet')).toBeVisible()

  await page.getByRole('button', { name: 'Add your first question' }).click()
  await page.getByLabel('Question', { exact: true }).fill(QUESTION)
  await page.getByLabel('Must include').fill('14 days\n\nreceipt')
  await page.getByLabel('Must not include (optional)').fill('30 days')
  await page.getByLabel('Note (optional)').fill('Refund policy changed in March')
  await page.getByRole('button', { name: 'Add question' }).last().click()

  await expect(page.getByText(QUESTION)).toBeVisible()
  await expect(page.getByText('Not checked yet')).toBeVisible()
  await expect(page.getByText(/Must include: “14 days”, “receipt”/)).toBeVisible()
}

test.describe('canary questions tab', () => {
  test.beforeEach(async ({ page }) => {
    await removeAllCanaries(page)
    await setHold(page, false)
  })

  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await setHold(page, false)
    await page.close()
  })

  test('an owner turns the review hold on and off, and it sticks', async ({ page }) => {
    await page.goto('/kb?tab=canaries')
    const hold = page.getByLabel(HOLD_LABEL)
    await expect(hold).not.toBeChecked()
    await hold.check()
    await expect(hold).toBeEnabled()
    await page.reload()
    await expect(page.getByLabel(HOLD_LABEL)).toBeChecked()
    await page.getByLabel(HOLD_LABEL).uncheck()
    await expect(page.getByLabel(HOLD_LABEL)).toBeEnabled()
    await page.reload()
    await expect(page.getByLabel(HOLD_LABEL)).not.toBeChecked()
  })

  test('an owner adds, edits and deletes a canary question', async ({ page }) => {
    await addCanary(page)

    await page.getByRole('button', { name: `Edit canary question: ${QUESTION}` }).click()
    await expect(page.getByLabel('Must include')).toHaveValue('14 days\nreceipt')
    await page.getByLabel('Must include').fill('14 days')
    await page.getByRole('button', { name: 'Save changes' }).click()
    await expect(page.getByText(/Must include: “14 days” ·/)).toBeVisible()

    await page.getByRole('button', { name: `Delete canary question: ${QUESTION}` }).click()
    await page.getByRole('button', { name: 'Keep' }).click()
    await expect(page.getByText(QUESTION)).toBeVisible()
    await page.getByRole('button', { name: `Delete canary question: ${QUESTION}` }).click()
    await page.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(page.getByText('No canary questions yet')).toBeVisible()
  })

  test('a phrase both required and ruled out is refused with the reason', async ({ page }) => {
    await page.goto('/kb?tab=canaries')
    await page.getByRole('button', { name: 'Add your first question' }).click()
    await page.getByLabel('Question', { exact: true }).fill(QUESTION)
    await page.getByLabel('Must include').fill('14 days')
    await page.getByLabel('Must not include (optional)').fill('14-Days')
    await page.getByRole('button', { name: 'Add question' }).last().click()
    await expect(page.getByRole('alert').filter({ hasText: 'both required and ruled out' })).toHaveText(
      `"14-Days" can't be both required and ruled out.`
    )
    await expect(page.getByLabel('Question', { exact: true })).toHaveValue(QUESTION)
  })

  test.describe('at a 375px phone width', () => {
    test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

    test('the tab, form and list fit without sideways scrolling', async ({ page }) => {
      await page.goto('/kb?tab=canaries')
      await page.getByRole('button', { name: 'Add your first question' }).click()
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      expect(await fits()).toBe(true)
      await page.screenshot({ path: 'test-results/kb-canaries-form-375.png', fullPage: true })
      await page.getByRole('button', { name: 'Cancel' }).click()

      await addCanary(page)
      expect(await fits()).toBe(true)
      await expect(page.getByRole('button', { name: `Edit canary question: ${QUESTION}` })).toBeInViewport()
      await page.screenshot({ path: 'test-results/kb-canaries-list-375.png', fullPage: true })
    })

    test('"Pin as canary" on an article opens the form with its question', async ({ page }) => {
      const { title, sourceId } = await uploadArticle(page)
      try {
        await page.goto('/kb')
        const row = page.locator('li, article, div').filter({ hasText: title }).filter({ has: page.getByRole('link', { name: 'Pin as canary' }) }).last()
        await row.getByRole('link', { name: 'Pin as canary' }).click()
        await expect(page.getByLabel('Question', { exact: true })).toHaveValue(title)
        await expect(page).not.toHaveURL(/pin=/)
        const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
        expect(await fits()).toBe(true)
        await page.screenshot({ path: 'test-results/kb-canaries-pin-375.png', fullPage: true })
      } finally {
        await page.request.delete(`/api/kb/sources/${sourceId}`)
      }
    })

    test('the review hold fits beside the list', async ({ page }) => {
      await addCanary(page)
      await page.getByLabel(HOLD_LABEL).check()
      await expect(page.getByLabel(HOLD_LABEL)).toBeEnabled()
      const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
      expect(await fits()).toBe(true)
      await page.screenshot({ path: 'test-results/kb-canaries-hold-375.png', fullPage: true })
    })
  })
})
