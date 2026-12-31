import { test, expect } from '@playwright/test'
import { randomInt } from 'node:crypto'
import postgres from 'postgres'

const question = 'How do I switch to the Tuesday notifications digest?'
const answer = 'Open Settings, pick Notifications, and choose the Tuesday digest.'

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 375, height: 812 } })

test('a new hosted workspace gets its first grounded AI reply on the card-free trial', async ({ page }) => {
  test.setTimeout(60_000)
  const providerId = String(randomInt(100_000_000_000, 1_000_000_000_000))
  const email = `fresh-signup-${providerId}@example.test`
  const db = postgres(process.env.DATABASE_URL!, { max: 1 })

  try {
    // Intercept the provider's browser page only. The app handles the actual
    // callback, code exchange, verified profile, and session cookies.
    await page.route(/^https:\/\/github\.com\/login\/oauth\/authorize\?/, async (route) => {
      const request = new URL(route.request().url())
      expect(request.searchParams.get('code_challenge')).toBeTruthy()
      const callback = new URL(request.searchParams.get('redirect_uri')!)
      expect(callback.origin).toBe(new URL(page.url()).origin)
      callback.searchParams.set('code', providerId)
      const state = request.searchParams.get('state')
      if (state) callback.searchParams.set('state', state)
      await route.fulfill({ status: 302, headers: { Location: callback.href } })
    })

    await page.goto('/login')
    await page.getByRole('button', { name: /sign in with github/i }).click()
    await expect(page).toHaveURL(/\/accept-terms(?:\?|$)/)
    await expect(page.getByText(email, { exact: true })).toBeVisible()
    expect(await db`SELECT id FROM users WHERE email = ${email}`).toHaveLength(0)

    const startTrial = page.getByRole('button', { name: 'Create account and start free trial' })
    await expect(startTrial).toBeDisabled()
    await page.getByRole('checkbox', { name: /I agree to the Terms of Service/ }).check()
    await startTrial.click()
    await expect(page.getByRole('heading', { name: 'Name your workspace' })).toBeVisible()

    const [workspace] = await db`
      SELECT m.org_id, s.status, s.stripe_subscription_id
      FROM users u
      JOIN memberships m ON m.user_id = u.id AND m.role = 'owner'
      JOIN subscriptions s ON s.org_id = m.org_id
      WHERE u.email = ${email}
    `
    expect(workspace).toMatchObject({ status: 'trialing', stripe_subscription_id: null })
    const orgId = workspace.org_id as number
    const [empty] = await db`SELECT count(*)::int AS count FROM kb_articles WHERE org_id = ${orgId}`
    expect(empty.count).toBe(0)

    await page.locator('input[name="name"]').fill('Avery Help Desk')
    await page.getByRole('button', { name: /^Continue/ }).click()
    await page.getByRole('button', { name: /skip for now.*connect later/i }).click()
    await page.getByRole('button', { name: /skip for now.*add content later/i }).click()
    await page.getByRole('button', { name: 'Go to dashboard' }).click()

    await expect(page).toHaveURL(/\/dashboard$/)
    await expect(page.getByRole('heading', { name: 'Give AI something to answer from' })).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
    await page.getByRole('link', { name: 'Open Knowledge Base' }).click()
    await page.getByRole('button', { name: '+ Write answer' }).click()
    await page.locator('#add-knowledge-question').fill(question)
    await page.locator('#add-knowledge-answer').fill(answer)
    await page.getByRole('button', { name: 'Add to knowledge base' }).click()
    await expect(page.getByRole('status').filter({ hasText: 'Added' })).toBeVisible()

    const status = await page.request.get('/api/billing/status')
    expect(status.ok()).toBe(true)
    expect(await status.json()).toMatchObject({ isAppTrial: true, used: 0, limit: null })
    await page.goto('/billing')
    await expect(page.getByTestId('usage-card').getByText('0', { exact: true })).toBeVisible()
    await expect(page.getByText('Automated replies are paused for the rest of your trial.')).toHaveCount(0)

    await page.goto('/dashboard')
    await expect(page.getByRole('heading', { name: 'Try a question from your docs' })).toBeVisible()
    await page.getByRole('link', { name: 'Open AI Chat' }).click()
    const previewLink = page.getByRole('link', { name: /Preview chat/ })
    const [preview] = await Promise.all([page.waitForEvent('popup'), previewLink.click()])
    const input = preview.getByRole('textbox', { name: 'Your question' })
    await expect(input).toBeVisible()
    await input.fill(question)
    await input.press('Enter')
    await expect(preview.getByTestId('chat-thread').getByText(answer, { exact: true })).toBeVisible({ timeout: 20_000 })

    await expect.poll(async () => {
      const billing = await page.request.get('/api/billing/status')
      return billing.ok() ? (await billing.json()).used : null
    }).toBe(1)
    await page.goto('/billing')
    await expect(page.getByTestId('usage-card').getByText('1', { exact: true })).toBeVisible()

    await expect.poll(async () => {
      const [spend] = await db`
        SELECT trial_chat_spend_micros > 0 AND trial_embedding_spend_micros > 0 AS recorded
        FROM orgs WHERE id = ${orgId}
      `
      return spend.recorded
    }).toBe(true)
  } finally {
    await db.end()
  }
})
