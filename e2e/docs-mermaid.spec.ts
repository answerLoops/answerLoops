import { expect, test } from '@playwright/test'

test.use({ reducedMotion: 'reduce' })

for (const colorScheme of ['light', 'dark'] as const) {
  test.describe(`Mermaid in the ${colorScheme} docs theme`, () => {
    test.use({ colorScheme })

    test('keeps the Docker flowchart readable and scrollable on mobile', async ({ page }) => {
      await page.addInitScript((theme) => localStorage.setItem('theme', theme), colorScheme)
      await page.goto('/docs/self-hosting/docker')
      await expect(page.locator('html')).toHaveClass(new RegExp(`\\b${colorScheme}\\b`))

      const diagram = page.getByRole('img', { name: /^The three containers/ })
      const svg = diagram.locator('svg[id^="mermaid-"]')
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

      await page.setViewportSize({ width: 375, height: 667 })
      expect((await label.boundingBox())?.height).toBeGreaterThan(12)
      await volume.scrollIntoViewIfNeeded()
      const card = await diagram.evaluate((element) => ({
        width: element.parentElement!.clientWidth,
        scrollLeft: element.parentElement!.scrollLeft,
      }))
      expect(card.width).toBeLessThanOrEqual(375)
      expect(card.scrollLeft).toBeGreaterThan(0)
    })
  })
}
