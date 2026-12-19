#!/usr/bin/env tsx
/**
 * End-to-end check of Pro overage invoicing against Stripe test mode.
 *
 * Unit tests fake Stripe. This runs the real calls: it creates a test-mode
 * customer and Pro subscription, records an overage month for a scratch
 * workspace, bills it with invoiceOverage() twice, and checks that Stripe
 * holds exactly one invoice for that month at the right amount. It then does
 * the same with a card that declines, and waits for the webhook to record
 * both outcomes in overage_charges.
 *
 * It refuses to run with a live key or a non-local database.
 *
 * Setup, in three terminals:
 *
 *   pnpm dev                                                   # the app, on :3000
 *   stripe listen --forward-to localhost:3000/api/billing/webhook
 *   pnpm tsx scripts/overage-test-mode.ts [--pay-now]
 *
 * The app and this script need the same DATABASE_URL, STRIPE_SECRET_KEY (a
 * test key), STRIPE_PRICE_PRO and STRIPE_PRICE_PRO_OVERAGE, and the app needs
 * the STRIPE_WEBHOOK_SECRET that `stripe listen` prints.
 *
 * Stripe attempts payment on a finalized invoice by itself, which can take a
 * while. --pay-now asks Stripe to attempt it straight away instead, so the run
 * finishes in seconds.
 *
 * The scratch workspaces and Stripe customers are removed at the end, pass or
 * fail. The last line is "overage test mode: OK" on success.
 */

import Stripe from 'stripe'
import { eq } from 'drizzle-orm'

/** Why this environment is unsafe to run against, or null when it is safe. */
export function testModeProblem(env: Record<string, string | undefined>): string | null {
  const key = env.STRIPE_SECRET_KEY
  if (!key) return 'STRIPE_SECRET_KEY is not set.'
  if (!/^(sk|rk)_test_/.test(key)) return 'STRIPE_SECRET_KEY is not a test-mode key. This script only runs against Stripe test mode.'
  if (!env.STRIPE_PRICE_PRO) return 'STRIPE_PRICE_PRO is not set.'
  if (!env.STRIPE_PRICE_PRO_OVERAGE) return 'STRIPE_PRICE_PRO_OVERAGE is not set.'
  const db = env.DATABASE_URL
  if (!db) return 'DATABASE_URL is not set.'
  let host: string
  try {
    host = new URL(db).hostname
  } catch {
    return 'DATABASE_URL is not a valid connection string.'
  }
  if (host !== 'localhost' && host !== '127.0.0.1') return 'DATABASE_URL must point at a local database.'
  return null
}

const WEBHOOK_WAIT_MS = 120_000
const PAYMENT_WAIT_MS = 10 * 60_000

function fail(message: string): never {
  throw new Error(message)
}

async function waitFor<T>(what: string, ms: number, read: () => Promise<T | null>): Promise<T> {
  const until = Date.now() + ms
  for (;;) {
    const value = await read()
    if (value !== null) return value
    if (Date.now() > until) fail(`Timed out waiting for ${what}.`)
    await new Promise((resolve) => setTimeout(resolve, 2000))
  }
}

async function main() {
  const problem = testModeProblem(process.env)
  if (problem) {
    console.error(problem)
    process.exit(1)
  }
  const payNow = process.argv.includes('--pay-now')

  const { getDb } = await import('../lib/db/drizzle')
  const { orgs, overageCharges } = await import('../lib/db/schema')
  const { hardPurgeOrg } = await import('../lib/db/queries/orgs')
  const { invoiceOverage } = await import('../lib/billing/overage-invoice')
  const { PLANS, overageCostCents, overageUnits } = await import('../lib/billing/plans')

  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!)
  const db = getDb()
  const overagePrice = await stripe.prices.retrieve(process.env.STRIPE_PRICE_PRO_OVERAGE!)
  if (overagePrice.livemode) fail('STRIPE_PRICE_PRO_OVERAGE is a live-mode price.')

  const orgIds: number[] = []
  const customerIds: string[] = []
  const period = '2026-11'
  const used = 4234
  const plan = PLANS.pro
  const units = overageUnits(used, plan)
  const amountCents = overageCostCents(used, plan)
  const blocks = amountCents / (plan.overageRatePer100Cents ?? 500)

  async function scenario(label: string, card: string) {
    const [org] = await db.insert(orgs).values({ name: `overage test mode: ${label}` }).returning({ id: orgs.id })
    orgIds.push(org.id)

    const customer = await stripe.customers.create({
      name: `overage test mode: ${label}`,
      payment_method: 'pm_card_visa',
      invoice_settings: { default_payment_method: 'pm_card_visa' },
      metadata: { org_id: String(org.id) },
    })
    customerIds.push(customer.id)
    const subscription = await stripe.subscriptions.create({
      customer: customer.id,
      items: [{ price: process.env.STRIPE_PRICE_PRO! }],
      metadata: { org_id: String(org.id) },
    })

    if (card !== 'pm_card_visa') {
      // The subscription's first invoice is paid; later charges use this card.
      const pm = await stripe.paymentMethods.attach(card, { customer: customer.id })
      await stripe.customers.update(customer.id, { invoice_settings: { default_payment_method: pm.id } })
      await stripe.subscriptions.update(subscription.id, { default_payment_method: pm.id })
    }

    const [row] = await db
      .insert(overageCharges)
      .values({ orgId: org.id, period, planId: 'pro', deflections: used, included: plan.deflectionsPerMonth, overageUnits: units, blocks, rateCents: plan.overageRatePer100Cents, amountCents })
      .returning()
    const charge = { ...row, stripeCustomerId: customer.id, stripeSubscriptionId: subscription.id }

    // Twice, as if the first run's result never reached the database.
    if ((await invoiceOverage(charge, { stripe })) !== 'invoiced') fail(`${label}: first invoiceOverage call failed`)
    if ((await invoiceOverage(charge, { stripe })) !== 'invoiced') fail(`${label}: second invoiceOverage call failed`)

    const invoices = await stripe.invoices.search({ query: `metadata['overage_key']:'${org.id}:${period}'` })
    if (invoices.data.length !== 1) fail(`${label}: expected one overage invoice, found ${invoices.data.length}`)
    const invoice = invoices.data[0]
    if (invoice.amount_due !== amountCents) fail(`${label}: invoice is for ${invoice.amount_due} cents, expected ${amountCents}`)
    const items = await stripe.invoiceItems.list({ invoice: invoice.id!, limit: 10 })
    if (items.data.length !== 1 || items.data[0].quantity !== blocks) fail(`${label}: expected one line with quantity ${blocks}`)
    console.log(`${label}: one invoice, ${blocks} blocks, ${amountCents} cents`)

    if (payNow) {
      await stripe.invoices.pay(invoice.id!).catch((error: unknown) => {
        if (!(error instanceof Stripe.errors.StripeCardError)) throw error
      })
    }
    return { orgId: org.id, invoiceId: invoice.id! }
  }

  async function chargeStatus(orgId: number) {
    const [row] = await db.select({ status: overageCharges.status }).from(overageCharges).where(eq(overageCharges.orgId, orgId))
    return row?.status
  }

  try {
    const paid = await scenario('card that pays', 'pm_card_visa')
    await waitFor('Stripe to collect the paid invoice', PAYMENT_WAIT_MS, async () =>
      (await stripe.invoices.retrieve(paid.invoiceId)).status === 'paid' ? true : null
    )
    await waitFor('the invoice.paid webhook to mark the charge paid', WEBHOOK_WAIT_MS, async () =>
      (await chargeStatus(paid.orgId)) === 'paid' ? true : null
    )
    console.log('card that pays: invoice paid, charge marked paid')

    const declined = await scenario('card that declines', 'pm_card_chargeCustomerFail')
    await waitFor('the invoice.payment_failed webhook to mark the charge failed', payNow ? WEBHOOK_WAIT_MS : PAYMENT_WAIT_MS, async () =>
      (await chargeStatus(declined.orgId)) === 'payment_failed' ? true : null
    )
    console.log('card that declines: charge marked payment_failed')
  } finally {
    for (const id of customerIds) await stripe.customers.del(id).catch(() => {})
    for (const id of orgIds) await hardPurgeOrg(id).catch(() => {})
  }

  console.log('overage test mode: OK')
  process.exit(0)
}

if (process.argv[1]?.endsWith('overage-test-mode.ts')) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
