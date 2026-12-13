import { readFileSync } from 'node:fs'
import { describe, it, expect, vi, beforeEach } from 'vitest'

// The billing webhook's overage work: whether the subscription has a card to
// charge (read fresh from Stripe), when the org started paying, and the status
// of overage invoices. The fixtures follow the pinned API version
// (2026-09-30.endive), where an invoice's subscription sits under
// parent.subscription_details.

const h = vi.hoisted(() => ({
  event: null as unknown,
  existing: null as null | Record<string, unknown>,
  byStripeId: null as null | Record<string, unknown>,
  byCustomer: null as null | Record<string, unknown>,
  sub: { default_payment_method: null as string | null, customer: { invoice_settings: { default_payment_method: null as string | null } } },
  upsertWelcome: vi.fn(),
  upsert: vi.fn(),
  setHasPaymentMethod: vi.fn(),
  setChargeStatus: vi.fn(),
  retrieve: vi.fn(),
}))

vi.mock('@/lib/billing/stripe', () => ({
  getStripe: () => ({
    webhooks: { constructEvent: () => h.event },
    subscriptions: { retrieve: h.retrieve },
  }),
}))
vi.mock('@/lib/db/queries/billing', () => ({
  upsertSubscription: h.upsert,
  upsertSubscriptionAndClaimWelcome: h.upsertWelcome,
  setHasPaymentMethod: h.setHasPaymentMethod,
  getSubscription: async () => h.existing,
  getSubscriptionByStripeId: async () => h.byStripeId,
  getSubscriptionByCustomerId: async () => h.byCustomer,
  claimWebhookEvent: async () => true,
  releaseWebhookEventClaim: vi.fn(async () => undefined),
  pruneOldWebhookEvents: async () => undefined,
}))
vi.mock('@/lib/db/queries/overage-charges', () => ({ setOverageChargeStatus: h.setChargeStatus }))
vi.mock('@/lib/db/queries/members', () => ({ getOrgOwner: async () => null }))
vi.mock('@/lib/email/send', () => ({ sendWelcomeEmail: vi.fn() }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() } }))

import { POST } from '@/app/api/billing/webhook/route'

const fixture = (name: string) => JSON.parse(readFileSync(`tests/fixtures/stripe/${name}.json`, 'utf8'))
const send = () =>
  POST(new Request('https://app.test/api/billing/webhook', { method: 'POST', headers: { 'stripe-signature': 't' }, body: '{}' }))

function checkout(over: Record<string, unknown> = {}) {
  h.event = {
    id: 'evt_checkout',
    type: 'checkout.session.completed',
    created: 1766232000, // 2025-12-20T12:00:00Z
    data: {
      object: {
        mode: 'subscription',
        payment_status: 'paid',
        customer: 'cus_1',
        subscription: 'sub_1',
        metadata: { org_id: '7', plan_id: 'pro' },
        ...over,
      },
    },
  }
}

function subscriptionUpdated() {
  h.event = {
    id: 'evt_updated',
    type: 'customer.subscription.updated',
    created: 1766300000,
    data: {
      object: {
        id: 'sub_1',
        status: 'active',
        customer: 'cus_1',
        cancel_at_period_end: false,
        metadata: { org_id: '7' },
        items: { data: [{ price: { id: 'price_pro' }, current_period_start: 1766232000, current_period_end: 1768910400 }] },
      },
    },
  }
}

beforeEach(() => {
  process.env.STRIPE_WEBHOOK_SECRET = 'whsec_placeholder'
  process.env.STRIPE_PRICE_PRO = 'price_pro'
  h.existing = null
  h.byStripeId = { orgId: 7, planId: 'pro', status: 'active', lastEventCreated: 1 }
  h.byCustomer = { orgId: 7, planId: 'pro', stripeSubscriptionId: 'sub_1' }
  h.sub = { default_payment_method: null, customer: { invoice_settings: { default_payment_method: null } } }
  h.retrieve.mockReset().mockImplementation(async () => h.sub)
  h.upsertWelcome.mockReset().mockResolvedValue(true)
  h.upsert.mockReset()
  h.setHasPaymentMethod.mockReset()
  h.setChargeStatus.mockReset()
})

describe('card presence and paid start', () => {
  it('checkout with card sets hasPaymentMethod and paidStartedAt', async () => {
    h.sub.default_payment_method = 'pm_1'
    checkout()
    expect((await send()).status).toBe(200)
    expect(h.upsertWelcome.mock.calls[0][0]).toMatchObject({
      hasPaymentMethod: true,
      paidStartedAt: '2025-12-20T12:00:00.000Z',
    })
    expect(h.retrieve).toHaveBeenCalledWith('sub_1', { expand: ['customer'] })
  })

  it('a trial converting at checkout starts the paid count then', async () => {
    h.existing = { orgId: 7, planId: 'enterprise', status: 'trialing', stripeSubscriptionId: null, lastEventCreated: null, paidStartedAt: null }
    checkout()
    await send()
    expect(h.upsertWelcome.mock.calls[0][0]).toMatchObject({ paidStartedAt: '2025-12-20T12:00:00.000Z' })
  })

  it.each(['active', 'past_due'])('an upgrade from a %s paid plan keeps counting the whole month', async (status) => {
    h.existing = { orgId: 7, planId: 'standard', status, stripeSubscriptionId: 'sub_old', lastEventCreated: 1, paidStartedAt: '2025-11-03T00:00:00.000Z' }
    checkout()
    expect((await send()).status).toBe(200)
    expect((h.upsertWelcome.mock.calls[0][0] as Record<string, unknown>).paidStartedAt).toBeUndefined()
  })

  it.each(['canceled', 'trial_expired'])('subscribing again after %s starts the paid count then', async (status) => {
    h.existing = { orgId: 7, planId: 'pro', status, stripeSubscriptionId: status === 'canceled' ? 'sub_old' : null, lastEventCreated: 1, paidStartedAt: '2025-10-03T00:00:00.000Z' }
    checkout()
    await send()
    expect(h.upsertWelcome.mock.calls[0][0]).toMatchObject({ paidStartedAt: '2025-12-20T12:00:00.000Z' })
  })

  it('100%-off checkout without card sets hasPaymentMethod false', async () => {
    checkout({ payment_status: 'no_payment_required' })
    await send()
    expect(h.upsertWelcome.mock.calls[0][0]).toMatchObject({ hasPaymentMethod: false, status: 'active' })
  })

  it("counts the customer's default card when the subscription has none", async () => {
    h.sub.customer.invoice_settings.default_payment_method = 'pm_customer'
    checkout()
    await send()
    expect(h.upsertWelcome.mock.calls[0][0]).toMatchObject({ hasPaymentMethod: true })
  })

  it('subscription.updated adding a card flips it true', async () => {
    h.sub.default_payment_method = 'pm_new'
    subscriptionUpdated()
    expect((await send()).status).toBe(200)
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ orgId: 7, hasPaymentMethod: true })
  })

  it('customer.updated with a new default card flips it true', async () => {
    h.sub.customer.invoice_settings.default_payment_method = 'pm_portal'
    h.event = {
      id: 'evt_customer',
      type: 'customer.updated',
      created: 1766300000,
      data: { object: { id: 'cus_1', invoice_settings: { default_payment_method: 'pm_portal' } } },
    }
    expect((await send()).status).toBe(200)
    expect(h.setHasPaymentMethod).toHaveBeenCalledWith(7, true)
  })

  it('customer.updated for an unknown customer does nothing', async () => {
    h.byCustomer = null
    h.event = { id: 'evt_c2', type: 'customer.updated', created: 1, data: { object: { id: 'cus_x', invoice_settings: {} } } }
    expect((await send()).status).toBe(200)
    expect(h.setHasPaymentMethod).not.toHaveBeenCalled()
  })

  it('a Stripe read failure returns 500 so the event is retried, never storing no card', async () => {
    h.retrieve.mockRejectedValue(new Error('stripe down'))
    checkout()
    expect((await send()).status).toBe(500)
    expect(h.upsertWelcome).not.toHaveBeenCalled()
  })
})

describe('overage invoices', () => {
  it('overage invoice.paid marks ledger paid and stores hosted url', async () => {
    h.event = fixture('invoice-paid-overage')
    expect((await send()).status).toBe(200)
    expect(h.setChargeStatus).toHaveBeenCalledWith('in_overage_1', 'paid', 'https://invoice.stripe.com/i/acct_test/overage-1')
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('overage invoice.payment_failed marks ledger payment_failed and leaves subscription status untouched', async () => {
    const event = fixture('invoice-paid-overage')
    event.type = 'invoice.payment_failed'
    event.data.object.status = 'open'
    h.event = event
    expect((await send()).status).toBe(200)
    expect(h.setChargeStatus).toHaveBeenCalledWith('in_overage_1', 'payment_failed', 'https://invoice.stripe.com/i/acct_test/overage-1')
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('non-overage invoice paths unchanged: a failed subscription invoice marks past_due', async () => {
    h.event = fixture('invoice-payment-failed-subscription')
    expect((await send()).status).toBe(200)
    expect(h.setChargeStatus).not.toHaveBeenCalled()
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ orgId: 7, status: 'past_due', stripeSubscriptionId: 'sub_1' })
  })

  it('a paid subscription invoice is ignored', async () => {
    const event = fixture('invoice-payment-failed-subscription')
    event.type = 'invoice.paid'
    h.event = event
    expect((await send()).status).toBe(200)
    expect(h.setChargeStatus).not.toHaveBeenCalled()
    expect(h.upsert).not.toHaveBeenCalled()
  })
})

describe('card presence edge cases', () => {
  it('customer.updated after the default card is removed flips it false', async () => {
    // Neither the subscription nor the customer has a card any more.
    h.event = {
      id: 'evt_customer_removed',
      type: 'customer.updated',
      created: 1766300000,
      data: { object: { id: 'cus_1', invoice_settings: { default_payment_method: null } } },
    }
    expect((await send()).status).toBe(200)
    expect(h.retrieve).toHaveBeenCalledWith('sub_1', { expand: ['customer'] })
    expect(h.setHasPaymentMethod).toHaveBeenCalledWith(7, false)
  })

  it('customer.updated for an org whose subscription has no Stripe id reads nothing and writes nothing', async () => {
    h.byCustomer = { orgId: 7, planId: 'pro', stripeSubscriptionId: null }
    h.event = { id: 'evt_c3', type: 'customer.updated', created: 1, data: { object: { id: 'cus_1', invoice_settings: {} } } }
    expect((await send()).status).toBe(200)
    expect(h.retrieve).not.toHaveBeenCalled()
    expect(h.setHasPaymentMethod).not.toHaveBeenCalled()
  })

  it('customer.updated returns 500 when Stripe cannot be read, so the card flag is never guessed', async () => {
    h.retrieve.mockRejectedValue(new Error('stripe down'))
    h.event = { id: 'evt_c4', type: 'customer.updated', created: 1, data: { object: { id: 'cus_1', invoice_settings: {} } } }
    expect((await send()).status).toBe(500)
    expect(h.setHasPaymentMethod).not.toHaveBeenCalled()
  })
})

describe('subscription invoice failures under parent.subscription_details', () => {
  it('reads an expanded subscription object, not only a string id', async () => {
    const event = fixture('invoice-payment-failed-subscription')
    event.data.object.parent.subscription_details.subscription = { id: 'sub_1', object: 'subscription' }
    h.event = event
    expect((await send()).status).toBe(200)
    expect(h.upsert.mock.calls[0][0]).toMatchObject({ orgId: 7, status: 'past_due', stripeSubscriptionId: 'sub_1', planId: 'pro' })
  })

  it('ignores a failed invoice that carries the subscription only at the top level', async () => {
    // The pinned API version never sends this shape; reading it would mean the
    // handler is looking in the wrong place.
    const event = fixture('invoice-payment-failed-subscription')
    event.data.object.subscription = 'sub_1'
    delete event.data.object.parent
    h.event = event
    expect((await send()).status).toBe(200)
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('does not mark past_due when the subscription details carry no org id', async () => {
    const event = fixture('invoice-payment-failed-subscription')
    event.data.object.parent.subscription_details.metadata = {}
    h.event = event
    expect((await send()).status).toBe(200)
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('skips a failure older than the last applied subscription event', async () => {
    const event = fixture('invoice-payment-failed-subscription')
    h.byStripeId = { orgId: 7, planId: 'pro', status: 'active', lastEventCreated: event.created + 60 }
    h.event = event
    expect((await send()).status).toBe(200)
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('does not invent a subscription row when none exists', async () => {
    h.byStripeId = null
    h.event = fixture('invoice-payment-failed-subscription')
    expect((await send()).status).toBe(200)
    expect(h.upsert).not.toHaveBeenCalled()
  })

  it('an overage invoice without an id touches neither the ledger nor the subscription', async () => {
    const event = fixture('invoice-paid-overage')
    delete event.data.object.id
    h.event = event
    expect((await send()).status).toBe(200)
    expect(h.setChargeStatus).not.toHaveBeenCalled()
    expect(h.upsert).not.toHaveBeenCalled()
  })
})
