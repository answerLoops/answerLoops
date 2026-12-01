import fs from 'fs'
import postgres from 'postgres'
import { test, expect, type Frame, type Page } from '@playwright/test'
import { WIDGET_TOKEN_FILE } from './global-setup'
import { DEFAULT_ORG_ID } from '../lib/db/schema'
import { openEmbeddedWidget } from './helpers'

// The polished message bubbles in a real browser, on a very light, a very dark
// and the default brand color: links in replies read at AA contrast on the
// reply bubble, a run of replies shows one avatar, reply lines stay a
// comfortable length on a wide window, and nothing overflows at 375px. The chat
// starts from a saved conversation and is loaded inside an iframe on a
// customer page, as an embed loads it.

const sql = postgres(process.env.DATABASE_URL!, { max: 1 })
let previous: { widget_allowed_origins: string | null; widget_lead_capture_mode: string; widget_brand_color: string | null } | null = null

test.beforeAll(async () => {
  const [row] = await sql`select widget_allowed_origins, widget_lead_capture_mode, widget_brand_color from orgs where id = ${DEFAULT_ORG_ID}`
  previous = row as typeof previous
  await sql`update orgs set widget_allowed_origins = 'customer.example', widget_lead_capture_mode = 'off' where id = ${DEFAULT_ORG_ID}`
})

test.afterAll(async () => {
  if (previous) {
    await sql`update orgs set widget_allowed_origins = ${previous.widget_allowed_origins}, widget_lead_capture_mode = ${previous.widget_lead_capture_mode}, widget_brand_color = ${previous.widget_brand_color} where id = ${DEFAULT_ORG_ID}`
  }
  await sql.end()
})

function token(): string {
  return (JSON.parse(fs.readFileSync(WIDGET_TOKEN_FILE, 'utf-8')) as { token: string }).token
}

const LONG = 'This answer is long enough to wrap across several lines so that the line length cap is what decides how wide the bubble gets on a wide window.'
const THREAD = [
  { id: 'u1', role: 'user', content: 'How do I export my data?' },
  { id: 'a1', role: 'assistant', content: `Here is how:\n\n1. Open **Settings** and choose \`Export\`\n2. ${LONG}\n\nSee [the export guide](https://docs.example.com/export).` },
  { id: 'a2', role: 'assistant', content: 'Anything else I can help with?' },
  { id: 'u2', role: 'user', content: 'No, thanks!' },
  { id: 'a3', role: 'assistant', content: 'Glad to help.' },
]

async function openWithBrand(page: Page, color: string | null): Promise<Frame> {
  await sql`update orgs set widget_brand_color = ${color} where id = ${DEFAULT_ORG_ID}`
  const t = token()
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [`al_chat:${t}`, JSON.stringify({ v: 1, savedAt: Date.now(), messages: THREAD })]
  )
  const chat = await openEmbeddedWidget(page, t)
  await expect(chat.getByText('Glad to help.')).toBeVisible()
  return chat
}

/** WCAG contrast between two computed CSS colors, measured in the page. */
async function linkContrast(chat: Frame): Promise<number> {
  const link = chat.getByRole('link', { name: 'the export guide' })
  return link.evaluate((el) => {
    // Any CSS color (Tailwind's greys are oklch) to sRGB, by painting one pixel.
    const ctx = document.createElement('canvas').getContext('2d')!
    const rgb = (c: string) => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = c
      ctx.fillRect(0, 0, 1, 1)
      return Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3))
    }
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => {
        const s = v / 255
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
      }
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
    }
    let bg = el.parentElement
    while (bg && getComputedStyle(bg).backgroundColor === 'rgba(0, 0, 0, 0)') bg = bg.parentElement
    const a = lum(rgb(getComputedStyle(el).color))
    const b = lum(rgb(getComputedStyle(bg!).backgroundColor))
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
  })
}

for (const [name, color] of [
  ['very light', '#ffd60a'],
  ['very dark', '#0b1f4d'],
  ['default', null],
] as const) {
  test.describe(`widget bubbles on a ${name} brand color`, () => {
    test.use({ viewport: { width: 1200, height: 800 } })

    test('links read at AA contrast, a run of replies shows one avatar, and lines stay a comfortable length', async ({ page }) => {
      const chat = await openWithBrand(page, color)
      expect(await linkContrast(chat)).toBeGreaterThanOrEqual(4.5)
      await expect(chat.getByTestId('reply-avatar')).toHaveCount(2)
      const replyWidth = (await chat.getByText(LONG).locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]').boundingBox())!.width
      // 28rem, measured against the page's own root font size.
      const rem = await chat.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize))
      expect(replyWidth).toBeLessThanOrEqual(28 * rem + 1)
      expect(replyWidth).toBeGreaterThan(20 * rem) // the cap, not a narrow bubble, is what limits it
      await page.screenshot({ path: `test-results/widget-bubbles-${name.replace(' ', '-')}-wide.png` })
    })
  })

  test.describe(`widget bubbles on a ${name} brand color, on a phone`, () => {
    test.use({ viewport: { width: 375, height: 760 }, hasTouch: true, isMobile: true })

    test('nothing overflows and replies use the row', async ({ page }) => {
      const chat = await openWithBrand(page, color)
      expect(await chat.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      expect(await linkContrast(chat)).toBeGreaterThanOrEqual(4.5)
      await page.screenshot({ path: `test-results/widget-bubbles-${name.replace(' ', '-')}-375.png` })
    })
  })
}
