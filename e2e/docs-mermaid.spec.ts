import { expect, test } from '@playwright/test'

test.use({ reducedMotion: 'reduce' })

const diagramName = /^The three containers/

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`Mermaid in the ${colorScheme} docs theme`, () => {
    test.use({ colorScheme })

    test.beforeEach(async ({ page }) => {
      await page.addInitScript((theme) => localStorage.setItem('theme', theme), colorScheme)
    })

    test('fits the Docker flowchart inside its desktop and tablet card', async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 })
      await page.goto('/docs/self-hosting/docker')
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${colorScheme}\\b`))

      const card = page.getByRole('region', { name: diagramName })
      const svg = card.locator('svg[id^="mermaid-"]')
      const label = svg.getByText('Your browser', { exact: true })
      const volume = svg.getByText('postgres-data volume', { exact: true })
      await expect(label).toBeVisible()
      // Incorrect SVG bounds scale this label down to a few pixels.
      expect((await label.boundingBox())?.height).toBeGreaterThan(12)
      expect(await volume.evaluate((element) => {
        const labelBounds = element.getBoundingClientRect()
        const svgBounds = element.closest('svg')!.getBoundingClientRect()
        return labelBounds.right <= svgBounds.right && labelBounds.bottom <= svgBounds.bottom
      })).toBe(true)

      const connectorColor = colorScheme === 'light' ? 'rgb(49, 94, 129)' : 'rgb(82, 124, 157)'
      await expect(svg.locator('.flowchart-link').first()).toHaveCSS('stroke', connectorColor)
      await expect(svg.locator('marker[id$="-pointEnd-margin"] .arrowMarkerPath')).toHaveCSS('fill', connectorColor)

      const horizontalOverflow = () => card.evaluate((element) => element.scrollWidth - element.clientWidth)
      await expect.poll(horizontalOverflow).toBe(0)
      for (const width of [1024, 768]) {
        await page.setViewportSize({ width, height: 900 })
        await expect.poll(horizontalOverflow).toBe(0)
      }
    })

    test('keeps the phone diagram readable and reachable with the keyboard', async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 667 })
      await page.goto('/docs/self-hosting/docker')

      const card = page.getByRole('region', { name: diagramName })
      const svg = card.locator('svg[id^="mermaid-"]')
      const label = svg.getByText('Your browser', { exact: true })
      const volume = svg.getByText('postgres-data volume', { exact: true })
      await expect(label).toBeVisible()
      expect((await label.boundingBox())?.height).toBeGreaterThan(12)
      expect(await card.evaluate((element) => element.clientWidth)).toBeLessThanOrEqual(375)

      await expect(card).toHaveAttribute('tabindex', '0')
      await card.focus()
      await expect(card).toBeFocused()
      await expect.poll(async () => {
        await card.press('ArrowRight')
        return volume.evaluate((element) => {
          const bounds = element.getBoundingClientRect()
          const cardBounds = element.closest('section')!.getBoundingClientRect()
          return bounds.left >= cardBounds.left && bounds.right <= cardBounds.right
        })
      }, { intervals: [50] }).toBe(true)
      expect(await card.evaluate((element) => element.scrollLeft)).toBeGreaterThan(0)
    })
  })
}
