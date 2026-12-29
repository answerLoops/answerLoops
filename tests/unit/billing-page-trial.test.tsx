// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BillingPage from '@/app/(dashboard)/billing/page'
import type { BillingOverage } from '@/lib/billing/overage'

const DAY = 24 * 60 * 60 * 1000

interface Status {
  planId: string
  status: string
  isTrialing: boolean
  isAppTrial: boolean
  trialEndsAt: string | null
  used: number
  limit: number | null
  cancelAtPeriodEnd: boolean
  currentPeriodEnd: string | null
  trialRepliesPaused?: boolean
  overage?: BillingOverage | null
}

function status(over: Partial<Status> = {}): Status {
  return {
    planId: 'standard',
    status: 'active',
    isTrialing: false,
    isAppTrial: false,
    trialEndsAt: null,
    used: 10,
    limit: 500,
    cancelAtPeriodEnd: false,
    currentPeriodEnd: null,
    ...over,
  }
}

function inDays(days: number) {
  // Offset by a few minutes so Math.ceil lands on the intended day count.
  return new Date(Date.now() + days * DAY - 5 * 60 * 1000).toISOString()
}

function json(body: unknown) {
  return Promise.resolve({ json: () => Promise.resolve(body) })
}

let fetchMock: ReturnType<typeof vi.fn>
const originalLocation = window.location

function mockFetch(data: Status, checkoutBody: unknown = { url: 'https://checkout.example/session' }) {
  fetchMock = vi.fn((input: string) => {
    if (input === '/api/billing/status') return json(data)
    if (input === '/api/billing/checkout') return json(checkoutBody)
    if (input === '/api/billing/portal') return json({ url: 'https://portal.example' })
    return json({})
  })
  vi.stubGlobal('fetch', fetchMock)
}

async function renderPage(data: Status) {
  mockFetch(data)
  render(<BillingPage />)
  await waitFor(() => expect(screen.queryByText(/Loading billing info/)).toBeNull())
}

beforeEach(() => {
  Object.defineProperty(window, 'location', {
    configurable: true,
    writable: true,
    value: { href: 'http://localhost/billing', assign(url: string) { this.href = url } },
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  Object.defineProperty(window, 'location', { configurable: true, writable: true, value: originalLocation })
})

describe('billing page app trial banner', () => {
  it('says no card is on file and nothing will be charged', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: inDays(5) }))
    expect(screen.getByText(/No card is on file and nothing will be charged/)).toBeTruthy()
    expect(screen.queryByText(/card will be charged/i)).toBeNull()
    expect(fetchMock).toHaveBeenCalledWith('/api/billing/status')
  })

  it('shows plural days left for several days', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: inDays(5) }))
    expect(screen.getByText('5 days left in your trial')).toBeTruthy()
  })

  it('uses singular for one day left', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: inDays(1) }))
    expect(screen.getByText('1 day left in your trial')).toBeTruthy()
  })

  it('says the trial ends today at zero days', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: new Date(Date.now() - 1000).toISOString() }))
    expect(screen.getByText('Your trial ends today')).toBeTruthy()
  })
})

describe('billing page Stripe trial banner', () => {
  it('says the card will be charged when the trial ends', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: false, trialEndsAt: inDays(4) }))
    expect(screen.getByText(/Your card will be charged when the trial ends/)).toBeTruthy()
    expect(screen.queryByText(/No card is on file/)).toBeNull()
  })
})

describe('billing page plan cards', () => {
  it('labels upgrade buttons "Subscribe to" for an app trial and marks the current card as an active trial', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: inDays(5) }))
    expect(screen.getByRole('button', { name: 'Subscribe to Pro' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Enterprise/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /Upgrade to/ })).toBeNull()
    expect(screen.getByText('Active trial')).toBeTruthy()
  })

  it('labels upgrade buttons "Upgrade to" when not an app trial', async () => {
    await renderPage(status({ status: 'active' }))
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Subscribe to/ })).toBeNull()
    expect(screen.getByText('Your current plan')).toBeTruthy()
    expect(screen.queryByText('Active trial')).toBeNull()
  })

  it('shows Active trial and "Upgrade to" buttons for a Stripe trial', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: false, trialEndsAt: inDays(4) }))
    expect(screen.getByText('Active trial')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Upgrade to Pro' })).toBeTruthy()
  })

  it('states every new account starts with a 14-day free trial, no card needed', async () => {
    await renderPage(status())
    expect(screen.getByText('Every new account starts with a 14-day free trial, no card needed')).toBeTruthy()
  })
})

describe('billing page manage subscription block', () => {
  it('is hidden for an app trial', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: inDays(5) }))
    expect(screen.queryByText(/Manage subscription/)).toBeNull()
    expect(screen.queryByText('Subscription management')).toBeNull()
  })

  it('is shown for a paid active plan', async () => {
    await renderPage(status({ status: 'active' }))
    expect(screen.getByRole('button', { name: /Manage subscription/ })).toBeTruthy()
  })

  it('is shown for a Stripe trial', async () => {
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: false, trialEndsAt: inDays(4) }))
    expect(screen.getByRole('button', { name: /Manage subscription/ })).toBeTruthy()
  })

  it('is hidden once the trial has expired', async () => {
    await renderPage(status({ status: 'trial_expired', isAppTrial: true }))
    expect(screen.queryByText(/Manage subscription/)).toBeNull()
  })
})

describe.each(['trial_expired', 'canceled'])('billing page with status %s', (s) => {
  it('shows the ended panel telling the user to add a card, with no current plan marked', async () => {
    await renderPage(status({ status: s, isAppTrial: s === 'trial_expired' }))
    expect(screen.getByText('Your trial has ended')).toBeTruthy()
    expect(screen.getByText(/add a card/i)).toBeTruthy()
    expect(screen.queryByText('Your current plan')).toBeNull()
    expect(screen.queryByText('Active trial')).toBeNull()
    expect(screen.queryByText('Usage this month')).toBeNull()
  })
})

describe('billing page checkout click', () => {
  it('POSTs the plan id to checkout and redirects to the returned url', async () => {
    const user = userEvent.setup()
    await renderPage(status({ status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: inDays(5) }))
    await user.click(screen.getByRole('button', { name: 'Subscribe to Pro' }))
    await waitFor(() => expect(window.location.href).toBe('https://checkout.example/session'))
    const call = fetchMock.mock.calls.find((c) => c[0] === '/api/billing/checkout')!
    expect(call[1].method).toBe('POST')
    expect(JSON.parse(call[1].body)).toEqual({ planId: 'pro' })
  })

  it('shows the error and does not redirect when checkout fails', async () => {
    const user = userEvent.setup()
    mockFetch(status({ status: 'trial_expired', isAppTrial: true }), { error: 'Checkout unavailable' })
    render(<BillingPage />)
    await waitFor(() => expect(screen.getByText('Your trial has ended')).toBeTruthy())
    await user.click(screen.getByRole('button', { name: 'Subscribe to Pro' }))
    await waitFor(() => expect(screen.getByText('Checkout unavailable')).toBeTruthy())
    expect(window.location.href).toBe('http://localhost/billing')
  })

  it('shows an error and does not redirect when checkout returns a non-https address', async () => {
    const user = userEvent.setup()
    mockFetch(status({ status: 'trial_expired', isAppTrial: true }), { url: 'javascript:alert(1)' })
    render(<BillingPage />)
    await waitFor(() => expect(screen.getByText('Your trial has ended')).toBeTruthy())
    await user.click(screen.getByRole('button', { name: 'Subscribe to Pro' }))
    await waitFor(() => expect(screen.getByText('Could not open checkout. Please try again.')).toBeTruthy())
    expect(window.location.href).toBe('http://localhost/billing')
  })
})

describe('billing page Enterprise card', () => {
  it('shows custom pricing and a Talk to us link instead of a price and checkout button', async () => {
    await renderPage(status({ status: 'active' }))
    const card = screen.getByText('Custom pricing').closest('div.rounded-xl') as HTMLElement
    expect(card.textContent).not.toMatch(/\$499/)
    const link = screen.getByRole('link', { name: 'Talk to us' }) as HTMLAnchorElement
    expect(link.href).toBe('https://cal.com/answerloops/15min')
    expect(screen.queryByRole('button', { name: /Enterprise/ })).toBeNull()
  })

  it('lists the same features as the pricing page', async () => {
    await renderPage(status({ status: 'active' }))
    const { PLAN_COPY } = await import('@/lib/marketing/pricing')
    for (const plan of ['standard', 'pro', 'enterprise'] as const) {
      for (const feature of PLAN_COPY[plan].features) {
        expect(screen.getAllByText(feature).length).toBeGreaterThan(0)
      }
    }
    expect(screen.getByText('Unlimited AI replies')).toBeTruthy()
  })

  it('sends a Pro workspace near its limit to Talk to us, not checkout', async () => {
    await renderPage(status({ planId: 'pro', limit: 3000, used: 2700 }))
    const link = screen.getByRole('link', { name: /Talk to us about Enterprise/ }) as HTMLAnchorElement
    expect(link.href).toBe('https://cal.com/answerloops/15min')
    expect(screen.queryByRole('button', { name: 'Upgrade to Enterprise →' })).toBeNull()
  })

  it('names an Enterprise workspace plan with custom pricing in the summary', async () => {
    await renderPage(status({ planId: 'enterprise', limit: null, used: 12 }))
    expect(screen.getByTestId('plan-summary').textContent).toBe('Enterprise · Custom pricing')
  })
})

describe('billing page plan summary', () => {
  const summary = () => screen.getByTestId('plan-summary').textContent

  it('names the plan and its price, and says when it renews', async () => {
    await renderPage(status({ planId: 'pro', limit: 3000, currentPeriodEnd: '2026-12-25T00:00:00.000Z' }))
    expect(summary()).toMatch(/^Pro · \$149\/mo · Renews /)
    expect(summary()).toContain('2026')
  })

  it('shows the price but no renewal date when the period end is unknown', async () => {
    await renderPage(status({ planId: 'standard', currentPeriodEnd: null }))
    expect(summary()).toBe('Standard · $49/mo')
  })

  it('leaves the renewal date out during a trial, since the trial banner says when it ends', async () => {
    await renderPage(
      status({ status: 'trialing', isTrialing: true, isAppTrial: false, trialEndsAt: inDays(4), currentPeriodEnd: '2026-12-25T00:00:00.000Z' })
    )
    expect(summary()).toBe('Standard · $49/mo')
  })

  it('leaves the renewal date out once the plan is set to cancel, which the badge already says', async () => {
    await renderPage(status({ cancelAtPeriodEnd: true, currentPeriodEnd: '2026-12-25T00:00:00.000Z' }))
    expect(summary()).toBe('Standard · $49/mo')
    expect(screen.getByText(/^Cancels /)).toBeTruthy()
  })

  it('leaves the renewal date out when the payment is past due', async () => {
    await renderPage(status({ status: 'past_due', currentPeriodEnd: '2026-12-25T00:00:00.000Z' }))
    expect(summary()).toBe('Standard · $49/mo')
  })

  it('shows no summary on the ended-trial panel, where the usage card is hidden', async () => {
    await renderPage(status({ status: 'trial_expired', isAppTrial: true }))
    expect(screen.queryByTestId('plan-summary')).toBeNull()
  })
})

describe('billing page layout order', () => {
  it('puts Manage subscription ahead of the plan cards, so paying customers see it first', async () => {
    await renderPage(status({ status: 'active' }))
    const manage = screen.getByRole('button', { name: /Manage subscription/ })
    const plans = screen.getByRole('heading', { name: 'Plans' })
    expect(manage.compareDocumentPosition(plans) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the usage card above both', async () => {
    await renderPage(status({ status: 'active' }))
    const usage = screen.getByRole('heading', { name: 'Usage this month' })
    const manage = screen.getByRole('button', { name: /Manage subscription/ })
    expect(usage.compareDocumentPosition(manage) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

function proOverage(over: Partial<BillingOverage> = {}): BillingOverage {
  return {
    softCap: true,
    overUnits: 0,
    accruedCents: 0,
    budgetCents: null,
    stopAtBudget: false,
    hasPaymentMethod: true,
    editable: true,
    blockedBy: null,
    history: [],
    ...over,
  }
}

const appTrial = () => status({ planId: 'enterprise', status: 'trialing', isTrialing: true, isAppTrial: true, trialEndsAt: inDays(5), used: 120, limit: null, overage: null })

describe('billing page trial usage', () => {
  it('trial page never renders a reply limit number', async () => {
    await renderPage(appTrial())
    const usage = screen.getByTestId('usage-card')
    expect(usage.textContent).toContain('120')
    expect(usage.textContent).not.toMatch(/unlimited/i)
    expect(usage.textContent).not.toMatch(/\/\s*[\d,]+/)
    expect(usage.textContent).not.toMatch(/remaining|% used/)
  })

  it('shows the overage budget disabled during the trial', async () => {
    await renderPage(appTrial())
    expect(screen.getByText('Overage budgets are available once your trial ends.')).toBeTruthy()
  })

  it('says automated replies are paused when the trial stopped them, without a number', async () => {
    await renderPage({ ...appTrial(), used: 4321, trialRepliesPaused: true })
    const notice = screen.getByText(/Automated replies are paused for the rest of your trial/)
    expect(notice.textContent).not.toMatch(/\d/)
  })
})

describe('billing page overage on Pro', () => {
  const pro = (overage: BillingOverage, used = 3200) =>
    status({ planId: 'pro', used, limit: 3000, overage })

  it('shows the budget card and the charge history', async () => {
    await renderPage(pro(proOverage({ overUnits: 200, accruedCents: 1000, history: [{ period: '2026-11', amountCents: 500, status: 'paid', invoiceUrl: 'https://invoice.test/1' }] })))
    expect(screen.getByText('200 over · $10 so far · charged after the month ends')).toBeTruthy()
    expect(screen.getByText('Overage charges')).toBeTruthy()
    expect(screen.getByRole('link', { name: /View invoice/ }).getAttribute('href')).toBe('https://invoice.test/1')
  })

  it('reloads the status after the budget is saved', async () => {
    const user = userEvent.setup()
    await renderPage(pro(proOverage()))
    fetchMock.mockImplementation((input: string) => {
      if (input === '/api/billing/overage-settings') return Promise.resolve({ ok: true, json: () => Promise.resolve({ budgetCents: 5000, stopAtBudget: false }) })
      if (input === '/api/billing/status') return json(pro(proOverage({ budgetCents: 5000 })))
      return json({})
    })
    await user.type(screen.getByLabelText('Monthly overage budget (USD)'), '50')
    await user.click(screen.getByRole('button', { name: 'Save budget' }))
    await waitFor(() => expect(fetchMock.mock.calls.filter((c) => c[0] === '/api/billing/status')).toHaveLength(2))
  })

  it('does not claim answers keep going out when the budget stopped them', async () => {
    await renderPage(pro(proOverage({ overUnits: 200, accruedCents: 1000, budgetCents: 1000, stopAtBudget: true, blockedBy: 'budget' })))
    const usage = screen.getByTestId('usage-card')
    expect(usage.textContent).not.toMatch(/keep going out/)
    expect(usage.textContent).toMatch(/paused/i)
  })

  it('warns a Pro workspace without a card that replies stop at the allowance', async () => {
    await renderPage(pro(proOverage({ hasPaymentMethod: false }), 2500))
    expect(screen.queryByText(/Answers keep going out past the limit/)).toBeNull()
    expect(screen.getByText(/stop at 3,000 until a card is added/)).toBeTruthy()
  })
})

describe('billing page overage card refresh', () => {
  it('shows the budget the server saved after reloading, not the typed value', async () => {
    const user = userEvent.setup()
    await renderPage(status({ planId: 'pro', used: 3200, limit: 3000, overage: proOverage() }))
    fetchMock.mockImplementation((input: string) => {
      if (input === '/api/billing/overage-settings') return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
      // The server rounds and stores its own value; the card must show it.
      if (input === '/api/billing/status') return json(status({ planId: 'pro', used: 3200, limit: 3000, overage: proOverage({ budgetCents: 7500, stopAtBudget: true }) }))
      return json({})
    })
    await user.type(screen.getByLabelText('Monthly overage budget (USD)'), '50')
    await user.click(screen.getByRole('button', { name: 'Save budget' }))
    await waitFor(() => expect(screen.getByLabelText('Monthly overage budget (USD)')).toHaveValue(75))
    expect(screen.getByRole('switch', { name: 'Stop answering when the budget is reached' })).toBeChecked()
  })

  it('heads the usage card "Usage this trial" during an app trial', async () => {
    await renderPage(appTrial())
    expect(screen.getByRole('heading', { name: 'Usage this trial' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Usage this month' })).toBeNull()
  })
})
