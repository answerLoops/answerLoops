import { test, expect, type Page } from '@playwright/test'

// The live preview on Settings → Widget → Widget appearance (#350), in a real
// browser: it follows the fields as they are typed without saving, sits below
// the controls on a phone with nothing scrolling sideways, and beside them on a
// wide screen. Nothing is saved, so the workspace's widget is left as it was.

const panel = (page: Page) => page.getByTestId('widget-preview-panel')

async function openWidgetSettings(page: Page) {
  await page.goto('/settings?tab=widget')
  await expect(page.getByTestId('widget-appearance')).toBeVisible({ timeout: 20_000 })
  await expect(panel(page)).toBeVisible()
}

test.describe('appearance preview on a phone', () => {
  test.use({ viewport: { width: 375, height: 900 }, hasTouch: true, isMobile: true })

  test('updates as the title is typed, sits below the controls, and nothing scrolls sideways', async ({ page }) => {
    await openWidgetSettings(page)
    const title = page.getByLabel('Chat title')
    await title.fill('Preview Help Desk')
    await expect(panel(page).getByText('Preview Help Desk')).toBeVisible()

    const save = page.getByRole('button', { name: 'Save appearance' })
    const saveBox = (await save.boundingBox())!
    const panelBox = (await panel(page).boundingBox())!
    expect(panelBox.y).toBeGreaterThan(saveBox.y)
    expect(panelBox.x).toBeGreaterThanOrEqual(0)
    expect(panelBox.x + panelBox.width).toBeLessThanOrEqual(375 + 0.5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)

    await panel(page).scrollIntoViewIfNeeded()
    await page.screenshot({ path: 'test-results/widget-appearance-preview-375.png', fullPage: false })

    // The whole sample conversation shows, down to the follow-up questions, inside the panel.
    await page.getByRole('button', { name: 'Conversation' }).tap()
    const followUps = panel(page).getByTestId('follow-ups')
    await expect(followUps).toBeVisible()
    const box = (await panel(page).boundingBox())!
    const last = (await followUps.boundingBox())!
    expect(last.y + last.height).toBeLessThanOrEqual(box.y + box.height + 0.5)
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await followUps.scrollIntoViewIfNeeded()
    await page.screenshot({ path: 'test-results/widget-appearance-preview-375-conversation.png' })
  })
})

test.describe('appearance preview on a wide screen', () => {
  test.use({ viewport: { width: 1600, height: 1000 } })

  test('sits beside the controls and follows the conversation view', async ({ page }) => {
    await openWidgetSettings(page)
    const titleBox = (await page.getByLabel('Chat title').boundingBox())!
    const panelBox = (await panel(page).boundingBox())!
    expect(panelBox.x).toBeGreaterThan(titleBox.x + titleBox.width - 1)

    // Choosing a size redraws the preview at it, without saving.
    await page.locator('label', { has: page.getByRole('radio', { name: /^Large/ }) }).click()
    await expect(panel(page)).toHaveAttribute('data-window-size', 'large')
    expect(Math.round((await panel(page).boundingBox())!.width)).toBe(520)
    await page.locator('label', { has: page.getByRole('radio', { name: /^Small/ }) }).click()
    expect(Math.round((await panel(page).boundingBox())!.width)).toBe(380)

    // Choosing a side moves the preview to it, without saving.
    await page.locator('label', { has: page.getByRole('radio', { name: /^Bottom left/ }) }).click()
    await expect(panel(page)).toHaveAttribute('data-bubble-side', 'left')
    await expect(page.getByTestId('widget-preview-bubble')).toHaveAttribute('data-bubble-side', 'left')
    await page.locator('label', { has: page.getByRole('radio', { name: /^Bottom right/ }) }).click()
    await expect(panel(page)).toHaveAttribute('data-bubble-side', 'right')

    await page.getByRole('button', { name: 'Conversation' }).click()
    await expect(panel(page).getByText('How do I add the chat to my website?')).toBeVisible()
    // With no brand color the preview uses the answerLoops blue a visitor sees, not the dashboard theme.
    const bubble = panel(page).getByText('How do I add the chat to my website?')
    expect(await bubble.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgb(37, 99, 235)')
    await page.screenshot({ path: 'test-results/widget-appearance-preview-1600.png' })
  })
})
