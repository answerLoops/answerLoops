import { test, expect, type Page } from '@playwright/test'

// Canary questions tab on the KB page: an owner adds a question with the
// phrases its answer must and must not include, edits it, and deletes it. The
// same flow runs at a 375px phone width, where nothing may scroll sideways.

const QUESTION = 'How long do refunds take for annual plans bought through a reseller?'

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
  await page.getByLabel('Question').fill(QUESTION)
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
    await page.getByLabel('Question').fill(QUESTION)
    await page.getByLabel('Must include').fill('14 days')
    await page.getByLabel('Must not include (optional)').fill('14-Days')
    await page.getByRole('button', { name: 'Add question' }).last().click()
    await expect(page.getByRole('alert').filter({ hasText: 'both required and ruled out' })).toHaveText(
      `"14-Days" can't be both required and ruled out.`
    )
    await expect(page.getByLabel('Question')).toHaveValue(QUESTION)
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
  })
})
