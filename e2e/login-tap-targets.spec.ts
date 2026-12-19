import { test, expect } from '@playwright/test'
import { RETURNING_VISITOR_COOKIE, signReturningVisitor } from '../lib/auth/returning-visitor'

// The plain sign-in screen a returning visitor sees, on a phone: the logo,
// "Start a free trial" and the footer links are each at least 44px tall, so
// they are easy to tap and to tell apart, and nothing scrolls sideways. The
// visitor is signed out and carries a marker signed with the e2e server's
// secret, as a browser that has signed in before would.

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 375, height: 800 }, hasTouch: true, isMobile: true })

test('every link on the plain sign-in screen is comfortable to tap at 375px', async ({ page, context, baseURL }) => {
  const marker = await signReturningVisitor(process.env.AUTH_SECRET)
  expect(marker).not.toBeNull()
  await context.addCookies([{ name: RETURNING_VISITOR_COOKIE, value: marker!, url: baseURL! }])
  await page.goto('/login')
  await expect(page.getByRole('heading', { name: /welcome back/i })).toBeVisible()

  const links = [
    page.getByRole('link', { name: /start a free trial/i }),
    page.getByRole('link', { name: /terms of service/i }),
    page.getByRole('link', { name: /privacy policy/i }),
    page.getByRole('link', { name: /^docs$/i }),
  ]
  const logo = page.getByRole('link', { name: /answerloops home/i })
  if (await logo.count()) links.push(logo)
  for (const link of links) {
    const box = (await link.boundingBox())!
    expect(box.height, await link.textContent() ?? 'logo').toBeGreaterThanOrEqual(44)
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  await page.screenshot({ path: 'test-results/login-welcome-back-375.png' })
})
