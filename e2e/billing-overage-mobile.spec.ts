import { test, expect, type Page } from '@playwright/test'

// The Billing page's overage budget card and charge history at a 375px phone
// width. The status response is supplied by the test so each billing state
// renders without a Stripe account behind it.

const base = {
  isTrialing: false,
  isAppTrial: false,
  trialEndsAt: null,
  cancelAtPeriodEnd: false,
  currentPeriodEnd: '2027-01-12T00:00:00.000Z',
}

const proOverStatus = {
  ...base,
  planId: 'pro',
  status: 'active',
  used: 15_345,
  limit: 3000,
  overage: {
    softCap: true,
    overUnits: 12_345,
    accruedCents: 61_750,
    budgetCents: 100_000,
    stopAtBudget: true,
    hasPaymentMethod: true,
    editable: true,
    blockedBy: null,
    history: [
      { period: '2026-11', amountCents: 123_450, status: 'payment_failed', invoiceUrl: 'https://invoice.test/11' },
      { period: '2026-10', amountCents: 500, status: 'paid', invoiceUrl: 'https://invoice.test/10' },
      { period: '2026-09', amountCents: 1250, status: 'pending', invoiceUrl: null },
    ],
  },
}

const trialStatus = {
  ...base,
  planId: 'enterprise',
  status: 'trialing',
  isTrialing: true,
  isAppTrial: true,
  trialEndsAt: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString(),
  used: 120,
  limit: null,
  trialRepliesPaused: true,
  overage: null,
}

async function openBilling(page: Page, status: unknown) {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.route('**/api/billing/status', (route) => route.fulfill({ json: status }))
  await page.goto('/billing')
  await expect(page.getByText('Loading billing info…')).toBeHidden()
}

async function expectNoSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
  expect(overflow).toBeLessThanOrEqual(0)
}

test.describe('billing overage at 375px', () => {
  test('Pro over its allowance with a budget and history fits the screen', async ({ page }, info) => {
    await openBilling(page, proOverStatus)
    await expect(page.getByText('12,345 over · $617.50 so far · charged after the month ends')).toBeVisible()
    await expect(page.getByLabel('Monthly overage budget (USD)')).toHaveValue('1000')
    await expect(page.getByRole('heading', { name: 'Overage charges' })).toBeVisible()
    await expect(page.getByRole('link', { name: /View invoice/ }).first()).toBeVisible()
    await expectNoSidewaysScroll(page)
    await page.screenshot({ path: info.outputPath('billing-pro-375.png'), fullPage: true })
  })

  test('the trial shows the disabled budget card and no reply limit', async ({ page }, info) => {
    await openBilling(page, trialStatus)
    await expect(page.getByText('Overage budgets are available once your trial ends.')).toBeVisible()
    await expect(page.getByText('Automated replies are paused for the rest of your trial.')).toBeVisible()
    await expect(page.getByTestId('usage-card')).not.toContainText('/')
    await expectNoSidewaysScroll(page)
    await page.screenshot({ path: info.outputPath('billing-trial-375.png'), fullPage: true })
  })
})
