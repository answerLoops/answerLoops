import { beforeEach, describe, expect, it, vi } from 'vitest'

// invoiceOverage: one Stripe invoice per org per month, safe to re-run. Every
// step is persisted as it lands, and a re-run first looks for what an earlier
// run already created, so a crash between steps never makes a second invoice.

const h = vi.hoisted(() => ({
  saved: [] as Record<string, unknown>[],
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/overage-charges', () => ({
  updateOverageCharge: vi.fn(async (id: number, patch: Record<string, unknown>) => {
    h.saved.push({ id, ...patch })
  }),
}))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

import { invoiceOverage, type OverageChargeRow } from '@/lib/billing/overage-invoice'

function charge(over: Partial<OverageChargeRow> = {}): OverageChargeRow {
  return {
    id: 11,
    orgId: 7,
    period: '2026-12',
    planId: 'pro',
    deflections: 4234,
    included: 3000,
    overageUnits: 1234,
    blocks: 13,
    rateCents: 500,
    amountCents: 6500,
    status: 'pending',
    stripeInvoiceId: null,
    stripeInvoiceItemId: null,
    hostedInvoiceUrl: null,
    lastError: null,
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: 'sub_1',
    ...over,
  }
}

function fakeStripe(state: { searchHits?: { id: string; status: string }[]; items?: { id: string }[]; invoiceStatus?: string } = {}) {
  const invoice = (id: string, status = 'draft') => ({ id, status, hosted_invoice_url: status === 'draft' ? null : `https://invoice.test/${id}` })
  return {
    subscriptions: { retrieve: vi.fn(async () => ({ id: 'sub_1', default_payment_method: 'pm_sub' })) },
    invoices: {
      search: vi.fn(async () => ({ data: state.searchHits ?? [] })),
      create: vi.fn(async () => invoice('in_new')),
      retrieve: vi.fn(async (id: string) => invoice(id, state.invoiceStatus ?? 'draft')),
      finalizeInvoice: vi.fn(async (id: string) => invoice(id, 'open')),
      voidInvoice: vi.fn(async (id: string) => invoice(id, 'void')),
    },
    invoiceItems: {
      list: vi.fn(async () => ({ data: state.items ?? [] })),
      create: vi.fn(async () => ({ id: 'ii_new' })),
    },
  }
}

beforeEach(() => {
  h.saved.length = 0
  vi.clearAllMocks()
  vi.stubEnv('STRIPE_PRICE_PRO_OVERAGE', 'price_overage')
})

describe('invoiceOverage', () => {
  it('creates, fills and finalizes one invoice, persisting each step', async () => {
    const stripe = fakeStripe()
    expect(await invoiceOverage(charge(), { stripe: stripe as never })).toBe('invoiced')

    expect(stripe.invoices.search).toHaveBeenCalledWith({ query: "metadata['overage_key']:'7:2026-12'" })
    const [params, opts] = stripe.invoices.create.mock.calls[0] as unknown as [Record<string, unknown>, { idempotencyKey: string }]
    expect(params).toMatchObject({
      customer: 'cus_1',
      collection_method: 'charge_automatically',
      auto_advance: false,
      pending_invoice_items_behavior: 'exclude',
      metadata: { kind: 'overage', org_id: '7', period: '2026-12', overage_key: '7:2026-12' },
    })
    expect(opts.idempotencyKey).toBe('overage:7:2026-12:invoice')

    const [item, itemOpts] = stripe.invoiceItems.create.mock.calls[0] as unknown as [Record<string, unknown>, { idempotencyKey: string }]
    expect(item).toMatchObject({
      customer: 'cus_1',
      invoice: 'in_new',
      pricing: { price: 'price_overage' },
      quantity: 13,
      description: 'Pro overage, December 2026: 1,234 AI replies over 3,000',
    })
    expect(itemOpts.idempotencyKey).toBe('overage:7:2026-12:item:in_new')
    expect(stripe.invoices.finalizeInvoice).toHaveBeenCalledWith('in_new', { auto_advance: true }, { idempotencyKey: 'overage:7:2026-12:finalize:in_new' })

    expect(h.saved).toEqual([
      { id: 11, stripeInvoiceId: 'in_new' },
      { id: 11, stripeInvoiceItemId: 'ii_new' },
      { id: 11, status: 'invoiced', hostedInvoiceUrl: 'https://invoice.test/in_new', lastError: null },
    ])
  })

  it("invoice uses the subscription's payment method", async () => {
    const stripe = fakeStripe()
    await invoiceOverage(charge(), { stripe: stripe as never })
    expect((stripe.invoices.create.mock.calls[0] as unknown[])[0]).toMatchObject({ default_payment_method: 'pm_sub' })
  })

  it("leaves the payment method to the customer's default when the subscription has none", async () => {
    const stripe = fakeStripe()
    stripe.subscriptions.retrieve.mockResolvedValue({ id: 'sub_1', default_payment_method: null } as never)
    await invoiceOverage(charge(), { stripe: stripe as never })
    expect((stripe.invoices.create.mock.calls[0] as unknown[])[0]).not.toHaveProperty('default_payment_method')
  })

  it('re-run with stored invoice id creates nothing', async () => {
    const stripe = fakeStripe({ items: [{ id: 'ii_old' }], invoiceStatus: 'open' })
    expect(await invoiceOverage(charge({ stripeInvoiceId: 'in_old', stripeInvoiceItemId: 'ii_old' }), { stripe: stripe as never })).toBe('invoiced')
    expect(stripe.invoices.search).not.toHaveBeenCalled()
    expect(stripe.invoices.create).not.toHaveBeenCalled()
    expect(stripe.invoiceItems.create).not.toHaveBeenCalled()
    expect(stripe.invoices.finalizeInvoice).not.toHaveBeenCalled()
    expect(h.saved.at(-1)).toMatchObject({ status: 'invoiced', hostedInvoiceUrl: 'https://invoice.test/in_old' })
  })

  it('re-run finds invoice by metadata and creates nothing', async () => {
    const stripe = fakeStripe({ searchHits: [{ id: 'in_found', status: 'draft' }], items: [{ id: 'ii_found' }] })
    expect(await invoiceOverage(charge(), { stripe: stripe as never })).toBe('invoiced')
    expect(stripe.invoices.create).not.toHaveBeenCalled()
    expect(stripe.invoiceItems.create).not.toHaveBeenCalled()
    expect(stripe.invoices.finalizeInvoice).toHaveBeenCalledWith('in_found', { auto_advance: true }, { idempotencyKey: 'overage:7:2026-12:finalize:in_found' })
    expect(h.saved[0]).toEqual({ id: 11, stripeInvoiceId: 'in_found' })
  })

  it('stripe error leaves pending with last_error', async () => {
    const stripe = fakeStripe()
    stripe.invoiceItems.create.mockRejectedValue(new Error('card_declined'))
    expect(await invoiceOverage(charge(), { stripe: stripe as never })).toBe('failed')
    expect(h.saved.at(-1)).toEqual({ id: 11, lastError: 'card_declined' })
    expect(h.saved.some((s) => s.status === 'invoiced')).toBe(false)
    expect(h.logger.error).toHaveBeenCalled()
  })

  it('fails without touching Stripe when the overage price is not configured', async () => {
    vi.stubEnv('STRIPE_PRICE_PRO_OVERAGE', '')
    const stripe = fakeStripe()
    expect(await invoiceOverage(charge(), { stripe: stripe as never })).toBe('failed')
    expect(stripe.invoices.create).not.toHaveBeenCalled()
  })

  it('fails when the org has no Stripe customer', async () => {
    const stripe = fakeStripe()
    expect(await invoiceOverage(charge({ stripeCustomerId: null }), { stripe: stripe as never })).toBe('failed')
    expect(stripe.invoices.create).not.toHaveBeenCalled()
  })

  it('replaces a stored invoice that Stripe finalized with no line, voiding it first', async () => {
    // e.g. adding the line kept failing until Stripe closed the draft on its own
    const stripe = fakeStripe({ invoiceStatus: 'open' })
    stripe.invoices.retrieve.mockImplementation(async (id: string) =>
      ({ id, status: id === 'in_stale' ? 'open' : 'draft', hosted_invoice_url: null }) as never
    )
    stripe.invoiceItems.list.mockImplementation(async () => ({ data: [] }))
    expect(await invoiceOverage(charge({ stripeInvoiceId: 'in_stale' }), { stripe: stripe as never })).toBe('invoiced')

    expect(stripe.invoices.voidInvoice).toHaveBeenCalledWith('in_stale')
    const [, opts] = stripe.invoices.create.mock.calls[0] as unknown as [unknown, { idempotencyKey: string }]
    expect(opts.idempotencyKey).toBe('overage:7:2026-12:invoice:after:in_stale')
    expect((stripe.invoiceItems.create.mock.calls[0] as unknown[])[0]).toMatchObject({ invoice: 'in_new', quantity: 13 })
    expect(h.saved[0]).toEqual({ id: 11, stripeInvoiceId: 'in_new' })
  })

  it('does not reuse the line id of an invoice it replaced', async () => {
    const stripe = fakeStripe()
    stripe.invoices.retrieve.mockImplementation(async (id: string) =>
      ({ id, status: id === 'in_stale' ? 'paid' : 'draft', hosted_invoice_url: null }) as never
    )
    stripe.invoiceItems.list.mockImplementation(async () => ({ data: [] }))
    await invoiceOverage(charge({ stripeInvoiceId: 'in_stale', stripeInvoiceItemId: 'ii_gone' }), { stripe: stripe as never })
    // a paid $0 invoice cannot be voided; it is left alone and replaced
    expect(stripe.invoices.voidInvoice).not.toHaveBeenCalled()
    expect(stripe.invoiceItems.create).toHaveBeenCalledTimes(1)
    expect(h.saved).toContainEqual({ id: 11, stripeInvoiceItemId: 'ii_new' })
  })

  it('skips a void invoice found by metadata and makes a new one', async () => {
    const stripe = fakeStripe({ searchHits: [{ id: 'in_void', status: 'void' }] })
    expect(await invoiceOverage(charge(), { stripe: stripe as never })).toBe('invoiced')
    expect(stripe.invoices.voidInvoice).not.toHaveBeenCalled()
    const [, opts] = stripe.invoices.create.mock.calls[0] as unknown as [unknown, { idempotencyKey: string }]
    expect(opts.idempotencyKey).toBe('overage:7:2026-12:invoice:after:in_void')
    expect(h.saved[0]).toEqual({ id: 11, stripeInvoiceId: 'in_new' })
  })

  it('keeps an open invoice found by metadata that already has its line', async () => {
    const stripe = fakeStripe({ searchHits: [{ id: 'in_void', status: 'void' }, { id: 'in_open', status: 'open' }], items: [{ id: 'ii_open' }], invoiceStatus: 'open' })
    expect(await invoiceOverage(charge(), { stripe: stripe as never })).toBe('invoiced')
    expect(stripe.invoices.create).not.toHaveBeenCalled()
    expect(stripe.invoices.finalizeInvoice).not.toHaveBeenCalled()
    expect(h.saved[0]).toEqual({ id: 11, stripeInvoiceId: 'in_open' })
  })
})
