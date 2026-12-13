import { test, expect } from '@playwright/test'

// SLA Configuration on Settings, General, at a 375px phone width. Each
// priority shows as its own card: the two hour fields carry their own labels,
// are big enough to tap, and nothing on the page scrolls sideways.

type Page = import('@playwright/test').Page

const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

/**
 * Where the first SLA row's two fields and its Save button sit, read once the
 * page has stopped moving.
 *
 * The Workspace name and daily email sections above SLA Configuration load
 * their data after the page renders, and each replaces a one-line "Loading…"
 * with a full form, pushing everything below it down. Boxes read with
 * separate calls can land on either side of that jump, so this waits for both
 * sections to finish and then reads all three boxes in a single layout pass.
 */
async function firstRowBoxes(page: Page) {
  await expect(page.getByText('Loading…', { exact: true })).toHaveCount(0)
  const firstRow = page.locator('form').filter({ has: page.getByLabel('Response (hours)') }).first()
  return firstRow.evaluate((form) => {
    const box = (el: Element | null) => {
      if (!el) return null
      const { x, y, width, height } = el.getBoundingClientRect()
      return { x, y, width, height }
    }
    return {
      response: box(form.querySelector('input[name="responseHours"]')),
      resolve: box(form.querySelector('input[name="resolveHours"]')),
      save: box(form.querySelector('button[type="submit"]')),
    }
  })
}

test.describe('phone width', () => {
  test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

  test('SLA rows stack into labeled cards on a phone', async ({ page }) => {
    await page.goto('/settings?tab=general')
    await expect(page.getByRole('heading', { name: 'SLA Configuration' })).toBeVisible()

    const responseFields = page.getByLabel('Response (hours)')
    const resolveFields = page.getByLabel('Resolve (hours)')
    await expect(responseFields).toHaveCount(4)
    await expect(resolveFields).toHaveCount(4)

    for (const field of [responseFields.first(), resolveFields.first()]) {
      await expect(field).toBeVisible()
      const box = await field.boundingBox()
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
    }

    // The visible field labels replace the desktop column headers.
    await expect(page.locator('form').getByText('Response (hours)', { exact: true }).first()).toBeVisible()
    await expect(page.locator('[aria-hidden="true"]').getByText('Priority', { exact: true })).toBeHidden()

    // Save sits on its own line below the two fields, not squeezed beside them.
    const { response: field, save } = await firstRowBoxes(page)
    expect(save && field && save.y >= field.y + field.height).toBe(true)
    expect(save?.height ?? 0).toBeGreaterThanOrEqual(44)

    expect(await fits(page)).toBe(true)
    await page.getByRole('heading', { name: 'SLA Configuration' }).scrollIntoViewIfNeeded()
    await page.screenshot({ path: 'test-results/sla-config-375.png', fullPage: true })
  })
})

test.describe('desktop width', () => {
  test.use({ viewport: { width: 1024, height: 800 } })

  test('SLA rows keep the four-column table from 640px up', async ({ page }) => {
    await page.goto('/settings?tab=general')
    await expect(page.getByRole('heading', { name: 'SLA Configuration' })).toBeVisible()

    const { response: r, resolve: s, save } = await firstRowBoxes(page)
    // One row: both fields and Save share a line, left to right.
    expect(r && s && save).toBeTruthy()
    expect(Math.abs(r!.y - s!.y)).toBeLessThan(8)
    expect(s!.x).toBeGreaterThan(r!.x)
    expect(save!.x).toBeGreaterThan(s!.x)
  })
})
