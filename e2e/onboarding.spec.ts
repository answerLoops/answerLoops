import { test, expect, type Page } from '@playwright/test'

// Onboarding wizard: 4-step flow (name → connect → seed → done).
// Tests step rendering, navigation, skip paths.

async function skipChannelAndKnowledge(page: Page) {
  await page.goto('/onboarding')
  await page.locator('input[name="name"]').fill('Test Workspace')
  await page.getByRole('button', { name: /^Continue/ }).click()
  await page.getByRole('button', { name: /skip for now.*connect later/i }).click()
  await page.getByRole('button', { name: /skip for now.*add content later/i }).click()
  await expect(page.getByRole('heading', { name: 'Your next step' })).toBeVisible()
}

test.describe('onboarding wizard', () => {
  test('renders step 1: workspace name', async ({ page }) => {
    await page.goto('/onboarding')
    // Progress bar shows 4 steps. Exact match: "Workspace" is also a
    // substring of the step-1 heading, intro paragraph, and field label.
    await expect(page.getByText('Workspace', { exact: true })).toBeVisible()
    await expect(page.getByText('Connect', { exact: true })).toBeVisible()
    await expect(page.getByText('Seed KB', { exact: true })).toBeVisible()
    await expect(page.getByText('Next step', { exact: true })).toBeVisible()
    // Step 1 name input
    await expect(page.locator('input[name="name"]')).toBeVisible()
  })

  test('step 1: can update workspace name and advance', async ({ page }) => {
    await page.goto('/onboarding')
    const nameInput = page.locator('input[name="name"]')
    await nameInput.fill('My Test Workspace')
    await page.getByRole('button', { name: /continue|next|save/i }).first().click()
    // Should advance to step 2 (connect)
    await expect(page.getByText(/discord|slack|connect/i).first()).toBeVisible({ timeout: 8_000 })
  })

  test('step 1: validates empty name', async ({ page }) => {
    await page.goto('/onboarding')
    const nameInput = page.locator('input[name="name"]')
    await nameInput.clear()
    await page.getByRole('button', { name: /continue|next|save/i }).first().click()
    // The name field is a native `required` input — the browser blocks
    // submission itself (no custom error text is rendered), so the
    // observable effect is that the field fails constraint validation and
    // the form never advances past step 1.
    await expect(nameInput).toHaveJSProperty('validity.valueMissing', true)
    await expect(nameInput).toBeVisible()
  })

  test('step 2: shows platform options (Discord + Slack)', async ({ page }) => {
    await page.goto('/onboarding')
    // Advance past step 1
    await page.locator('input[name="name"]').fill('Test Workspace')
    await page.getByRole('button', { name: /continue|next|save/i }).first().click()
    await expect(page.getByText(/discord/i).first()).toBeVisible({ timeout: 8_000 })
    await expect(page.getByText(/slack/i).first()).toBeVisible()
  })

  test('step 2: skip connect and advance to seed KB', async ({ page }) => {
    await page.goto('/onboarding')
    // Step 1
    await page.locator('input[name="name"]').fill('Test Workspace')
    await page.getByRole('button', { name: /continue|next|save/i }).first().click()
    // Step 2 — skip
    await expect(page.getByText(/discord|slack|connect/i).first()).toBeVisible({ timeout: 8_000 })
    const skipBtn = page.getByRole('button', { name: /skip/i })
    if (await skipBtn.isVisible()) {
      await skipBtn.click()
      await expect(page.getByText(/seed|knowledge base|import/i).first()).toBeVisible({ timeout: 8_000 })
    }
  })

  test('step 3: shows KB seed options (file + URL)', async ({ page }) => {
    await page.goto('/onboarding')
    // Step 1
    await page.locator('input[name="name"]').fill('Test Workspace')
    await page.getByRole('button', { name: /continue|next|save/i }).first().click()
    // Step 2 — skip
    await expect(page.getByText(/discord|slack|connect/i).first()).toBeVisible({ timeout: 8_000 })
    const skipBtn = page.getByRole('button', { name: /skip/i })
    if (await skipBtn.isVisible()) {
      await skipBtn.click()
      // Step 3 should show file/url options
      await expect(
        page.getByText(/upload|file|url|import/i).first()
      ).toBeVisible({ timeout: 8_000 })
    }
  })

  test('offers a next step after skipped setup at 375px and opens Integrations', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    await skipChannelAndKnowledge(page)

    const connect = page.getByRole('button', { name: 'Connect a channel' })
    await expect(connect).toBeVisible()
    await expect(page.getByRole('button', { name: 'Go to dashboard' })).toBeVisible()
    await expect.poll(() => page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )).toBe(true)

    await connect.click()
    await expect(page).toHaveURL(/\/integrations$/)
  })

  test('lets the owner finish onboarding and go to the dashboard', async ({ page }) => {
    await skipChannelAndKnowledge(page)
    await page.getByRole('button', { name: 'Go to dashboard' }).click()
    await expect(page).toHaveURL(/\/dashboard$/)
  })
})
