import { test, expect, type Page } from '@playwright/test'

// Daily email settings: an owner sees the fixed send time and picks the days
// on Settings, General, and the choice survives a reload. On Settings, Team,
// the owner can turn their own copy off and back on. Both run at a 375px
// phone width, where nothing may scroll sideways.

test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

/** The Daily email form; General has other forms with their own Save button. */
const digestForm = (page: Page) => page.locator('form', { has: page.getByRole('radio', { name: 'Weekdays' }) })

const fits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

async function resetSchedule(page: Page) {
  await page.goto('/settings?tab=general')
  const everyDay = page.getByLabel('Every day')
  await expect(everyDay).toBeEnabled()
  await everyDay.check()
  await digestForm(page).getByRole('button', { name: 'Save' }).click()
  await expect(digestForm(page).getByText('Saved')).toBeVisible()
}

test.describe('daily email settings', () => {
  test.afterAll(async ({ browser }) => {
    const page = await browser.newPage()
    await resetSchedule(page)
    await page.close()
  })

  test('an owner saves the days and they are still there after a reload', async ({ page }) => {
    await page.goto('/settings?tab=general')
    await expect(page.getByRole('heading', { name: 'Daily email' })).toBeVisible()
    await expect(digestForm(page).getByText('Sent at 8:45 AM Eastern.')).toBeVisible()

    await page.getByLabel('Weekdays').check()
    await digestForm(page).getByRole('button', { name: 'Save' }).click()
    await expect(digestForm(page).getByText('Saved')).toBeVisible()

    // The controls keep showing what was saved, not their first option.
    await expect(page.getByLabel('Weekdays')).toBeChecked()
    expect(await fits(page)).toBe(true)
    await page.screenshot({ path: 'test-results/daily-digest-general-375.png', fullPage: true })

    await page.reload()
    await expect(page.getByLabel('Weekdays')).toBeChecked()
    await expect(page.getByLabel('Every day')).not.toBeChecked()
  })

  test('an owner turns their own daily email off and back on', async ({ page }) => {
    await page.goto('/settings?tab=team')
    const toggle = page.getByRole('switch', { name: 'Daily email' })
    await expect(toggle).toHaveAttribute('aria-checked', 'true')

    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-checked', 'false')
    await page.reload()
    await expect(page.getByRole('switch', { name: 'Daily email' })).toHaveAttribute('aria-checked', 'false')

    await page.getByRole('switch', { name: 'Daily email' }).click()
    await expect(page.getByRole('switch', { name: 'Daily email' })).toHaveAttribute('aria-checked', 'true')
    await expect(page.getByRole('switch', { name: 'Daily email' })).toBeEnabled()
    expect(await fits(page)).toBe(true)
    await page.screenshot({ path: 'test-results/daily-digest-team-375.png', fullPage: true, animations: 'disabled' })
  })
})
