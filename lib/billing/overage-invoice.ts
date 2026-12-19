import type Stripe from 'stripe'
import { updateOverageCharge } from '@/lib/db/queries/overage-charges'
import type { overageCharges } from '@/lib/db/schema'
import { logger } from '@/lib/logger'
import { overagePriceId } from './plans'
import { getStripe } from './stripe'

const MOD = 'billing/overage-invoice'

/** A ledger row with the Stripe ids its invoice is billed to. */
export type OverageChargeRow = Omit<typeof overageCharges.$inferSelect, 'createdAt' | 'updatedAt'> & {
  stripeCustomerId: string | null
  stripeSubscriptionId: string | null
}

const count = (n: number) => n.toLocaleString('en-US')

function monthName(period: string): string {
  const [year, month] = period.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/**
 * Bills one closed month of Pro overage on its own Stripe invoice.
 *
 * Safe to run again after any failure. Each step is saved as it lands, and a
 * re-run reuses what an earlier run created: the invoice id stored on the row,
 * else an invoice found by its metadata (Stripe idempotency keys expire after
 * a day, so they alone cannot stop a later re-run from creating a second one),
 * else a new one. The line item and finalization are skipped when done.
 *
 * Any error is stored on the row, which stays pending for the next run.
 */
export async function invoiceOverage(
  charge: OverageChargeRow,
  deps: { stripe?: Stripe } = {}
): Promise<'invoiced' | 'failed'> {
  const key = `${charge.orgId}:${charge.period}`
  try {
    const price = overagePriceId()
    if (!price) throw new Error('STRIPE_PRICE_PRO_OVERAGE is not set')
    if (!charge.stripeCustomerId) throw new Error('No Stripe customer for this org')
    if (!charge.blocks || charge.blocks < 1) throw new Error('Nothing to invoice')

    const stripe = deps.stripe ?? getStripe()

    // An invoice can only carry this month's line while it is a draft. One
    // that left draft without its line (Stripe finalized it on its own, or it
    // was voided) is set aside, and a new one is made in its place.
    const hasLine = async (id: string) => (await stripe.invoiceItems.list({ invoice: id, limit: 1 })).data.length > 0
    const usable = async (inv: { id?: string; status?: string | null }) =>
      !!inv.id && inv.status !== 'void' && (inv.status === 'draft' || (await hasLine(inv.id)))
    let replaced: string | null = null
    const setAside = async (inv: { id?: string; status?: string | null }) => {
      replaced = inv.id ?? replaced
      // An open invoice with nothing on it would otherwise still reach the customer.
      if (inv.id && inv.status === 'open') await stripe.invoices.voidInvoice(inv.id)
    }

    let invoiceId = charge.stripeInvoiceId
    if (invoiceId) {
      const stored = await stripe.invoices.retrieve(invoiceId)
      if (!(await usable(stored))) {
        await setAside(stored)
        invoiceId = null
      }
    }
    if (!invoiceId) {
      const found = await stripe.invoices.search({ query: `metadata['overage_key']:'${key}'` })
      for (const hit of found.data) {
        if (hit.id === replaced) continue
        if (await usable(hit)) {
          invoiceId = hit.id ?? null
          break
        }
        await setAside(hit)
      }
      if (!invoiceId) {
        // The card the subscription is charged with. Without one, Stripe
        // falls back to the customer's default for invoices.
        const sub = charge.stripeSubscriptionId
          ? await stripe.subscriptions.retrieve(charge.stripeSubscriptionId)
          : null
        const pm = sub?.default_payment_method
        const paymentMethod = typeof pm === 'string' ? pm : pm?.id ?? null
        const created = await stripe.invoices.create(
          {
            customer: charge.stripeCustomerId,
            collection_method: 'charge_automatically',
            // Finalized below once its line is on it, never by Stripe while empty.
            auto_advance: false,
            pending_invoice_items_behavior: 'exclude',
            ...(paymentMethod ? { default_payment_method: paymentMethod } : {}),
            metadata: { kind: 'overage', org_id: String(charge.orgId), period: charge.period, overage_key: key },
          },
          { idempotencyKey: replaced ? `overage:${key}:invoice:after:${replaced}` : `overage:${key}:invoice` }
        )
        invoiceId = created.id ?? null
        if (!invoiceId) throw new Error('Stripe returned an invoice with no id')
      }
      await updateOverageCharge(charge.id, { stripeInvoiceId: invoiceId })
    }

    let itemId = replaced ? null : charge.stripeInvoiceItemId
    if (!itemId) {
      const existing = await stripe.invoiceItems.list({ invoice: invoiceId, limit: 1 })
      itemId = existing.data[0]?.id ?? null
      if (!itemId) {
        const item = await stripe.invoiceItems.create(
          {
            customer: charge.stripeCustomerId,
            invoice: invoiceId,
            pricing: { price },
            quantity: charge.blocks,
            description: `Pro overage, ${monthName(charge.period)}: ${count(charge.overageUnits ?? 0)} AI replies over ${count(charge.included ?? 0)}`,
          },
          { idempotencyKey: `overage:${key}:item:${invoiceId}` }
        )
        itemId = item.id
      }
      await updateOverageCharge(charge.id, { stripeInvoiceItemId: itemId })
    }

    let invoice = await stripe.invoices.retrieve(invoiceId)
    if (invoice.status === 'draft') {
      // auto_advance on finalize: Stripe then collects the payment itself.
      invoice = await stripe.invoices.finalizeInvoice(invoiceId, { auto_advance: true }, { idempotencyKey: `overage:${key}:finalize:${invoiceId}` })
    }

    await updateOverageCharge(charge.id, {
      status: 'invoiced',
      hostedInvoiceUrl: invoice.hosted_invoice_url ?? null,
      lastError: null,
    })
    return 'invoiced'
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error('overage invoice failed; will retry on the next run', { module: MOD, orgId: charge.orgId, period: charge.period, error })
    await updateOverageCharge(charge.id, { lastError: message.slice(0, 500) }).catch(() => {})
    return 'failed'
  }
}
