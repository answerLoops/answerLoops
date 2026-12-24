import { test, expect } from '@playwright/test'

// The AI Chat page in a real browser: the sidebar always shows its link under
// Integrations, on a phone (inside the navigation drawer) and on a wide screen,
// the link opens /ai-chat with the chat settings on it, and old links to the
// Settings tab it replaced land on the new page.

test.describe('AI Chat on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true })

  test('the drawer lists AI Chat under Integrations and opens the page without sideways scrolling', async ({ page }) => {
    await page.goto('/dashboard')
    await page.getByRole('button', { name: 'Open navigation' }).tap()
    const link = page.getByRole('link', { name: 'AI Chat', exact: true })
    await expect(link).toBeVisible()
    const integrations = (await page.getByRole('link', { name: 'Integrations', exact: true }).boundingBox())!
    const box = (await link.boundingBox())!
    expect(box.y).toBeGreaterThan(integrations.y)
    expect(box.x).toBeGreaterThan(integrations.x)
    expect(box.height).toBeGreaterThanOrEqual(32)

    await link.tap()
    await expect(page).toHaveURL(/\/ai-chat$/)
    await expect(page.getByRole('heading', { level: 1, name: 'AI Chat' })).toBeVisible()
    await expect(page.getByTestId('widget-appearance')).toBeVisible({ timeout: 20_000 })
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/ai-chat-page-375.png' })
  })
})

test.describe('AI Chat on a wide screen', () => {
  test.use({ viewport: { width: 1400, height: 900 } })

  test('the sidebar shows AI Chat on every page and marks it current on its own page', async ({ page }) => {
    await page.goto('/dashboard')
    const link = page.getByRole('link', { name: 'AI Chat', exact: true })
    await expect(link).toBeVisible()
    await expect(link).not.toHaveAttribute('aria-current', 'page')

    await link.click()
    await expect(page).toHaveURL(/\/ai-chat$/)
    await expect(page.getByRole('link', { name: 'AI Chat', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('link', { name: 'Integrations', exact: true })).not.toHaveAttribute('aria-current', 'page')
    await expect(page.getByRole('link', { name: 'Dashboard', exact: true })).not.toHaveAttribute('aria-current', 'page')
    await expect(page.getByTestId('widget-appearance')).toBeVisible({ timeout: 20_000 })
    await page.screenshot({ path: 'test-results/ai-chat-page-1400.png' })
  })

  test('an old link to the Settings tab opens the AI Chat page', async ({ page }) => {
    await page.goto('/settings?tab=widget')
    await expect(page).toHaveURL(/\/ai-chat$/)
    await expect(page.getByRole('heading', { level: 1, name: 'AI Chat' })).toBeVisible()
  })
})
