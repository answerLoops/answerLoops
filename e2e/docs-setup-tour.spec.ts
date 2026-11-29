import { test, expect } from '@playwright/test'

// The guided setup tour on the docs pages (#482), in a real browser: the full
// steps without JavaScript, one step at a time with Back and Next, a step
// linked to by its address, and no sideways scrolling at 375px.

const WIDGET = '/docs/product/chat-widget'

test.describe('setup tour on a phone', () => {
  test.use({ viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true })

  test('walks through the widget setup one step at a time, keeping the step in the address', async ({ page }) => {
    await page.goto(WIDGET)
    const tour = page.getByTestId('setup-tour')
    await tour.getByRole('button', { name: 'Guided setup' }).tap()
    await expect(tour.getByTestId('setup-tour-progress')).toHaveText('Step 1 of 4')
    await expect(page).toHaveURL(/#widget-setup-step-1$/)
    await expect(tour.getByRole('heading', { name: 'Allow your domain' })).toBeVisible()
    await expect(tour.getByRole('heading', { name: 'Copy the embed snippet' })).toBeHidden()

    await tour.getByRole('button', { name: 'Next' }).tap()
    await expect(tour.getByTestId('setup-tour-progress')).toHaveText('Step 2 of 4')
    await expect(page).toHaveURL(/#widget-setup-step-2$/)
    await expect(tour.getByRole('heading', { name: 'Copy the embed snippet' })).toBeVisible()
    // The code sample scrolls inside its own box; the page never scrolls sideways.
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.screenshot({ path: 'test-results/docs-setup-tour-375.png' })

    await tour.getByRole('button', { name: 'Back' }).tap()
    await expect(tour.getByTestId('setup-tour-progress')).toHaveText('Step 1 of 4')
  })

  test('opens at the step a link points to', async ({ page }) => {
    await page.goto(`${WIDGET}#widget-setup-step-3`)
    const tour = page.getByTestId('setup-tour')
    await expect(tour.getByTestId('setup-tour-progress')).toHaveText('Step 3 of 4')
    await expect(tour.getByRole('heading', { name: 'Paste it into your site' })).toBeVisible()
  })
})

test.describe('setup tour with a keyboard', () => {
  test('moves through the steps with Enter and puts focus on each new step', async ({ page }) => {
    await page.goto(WIDGET)
    const tour = page.getByTestId('setup-tour')
    await tour.getByRole('button', { name: 'Guided setup' }).focus()
    await page.keyboard.press('Enter')
    await tour.getByRole('button', { name: 'Next' }).focus()
    await page.keyboard.press('Enter')
    await expect(tour.getByTestId('setup-tour-progress')).toHaveText('Step 2 of 4')
    await expect(tour.locator('[aria-current="step"]')).toBeFocused()
    await expect(tour.locator('[aria-current="step"]')).toHaveAttribute('aria-label', 'Step 2 of 4: Copy the embed snippet')
    await tour.getByRole('button', { name: 'Show all steps' }).focus()
    await page.keyboard.press('Enter')
    await expect(tour.getByRole('button', { name: 'Guided setup' })).toBeFocused()
  })

  test('the Discord and Slack connect steps are tours too', async ({ page }) => {
    for (const [path, id] of [
      ['/docs/integrations/discord', 'discord-setup'],
      ['/docs/integrations/slack', 'slack-setup'],
    ]) {
      await page.goto(`${path}#${id}-step-2`)
      await expect(page.getByTestId('setup-tour-progress')).toHaveText(/^Step 2 of \d$/)
    }
  })
})

test.describe('setup tour without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('shows every step, with no guided controls', async ({ page }) => {
    await page.goto(WIDGET)
    const tour = page.getByTestId('setup-tour')
    for (const name of ['Allow your domain', 'Copy the embed snippet', 'Paste it into your site', 'Preview and test']) {
      await expect(tour.getByRole('heading', { name })).toBeVisible()
    }
    await expect(page.getByRole('button', { name: 'Guided setup' })).toHaveCount(0)
  })
})
