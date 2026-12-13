import { formatCents as dollars, type BillingOverage } from '@/lib/billing/overage'

const STATUS_LABEL: Record<BillingOverage['history'][number]['status'], { text: string; tone: string }> = {
  pending: { text: 'Being invoiced', tone: 'text-gray-500' },
  invoiced: { text: 'Invoice sent', tone: 'text-gray-600' },
  paid: { text: 'Paid', tone: 'text-green-700' },
  payment_failed: { text: 'Payment failed', tone: 'text-red-600' },
  void: { text: 'Voided', tone: 'text-gray-400' },
}

function monthName(period: string): string {
  const [year, month] = period.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** Past months' overage charges on Pro, newest first, with their invoices. */
export function OverageHistory({ history }: { history: BillingOverage['history'] }) {
  if (history.length === 0) return null
  return (
    <div className="rounded-xl border border-gray-200 bg-white p-6">
      <h2 className="text-sm font-semibold text-gray-900">Overage charges</h2>
      <ul className="mt-3 divide-y divide-gray-100">
        {history.map((row) => {
          const status = STATUS_LABEL[row.status]
          return (
            <li key={row.period} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2.5 text-sm">
              <span className="text-gray-900">{monthName(row.period)}</span>
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="font-medium text-gray-900">{dollars(row.amountCents)}</span>
                <span className={`text-xs ${status.tone}`}>{status.text}</span>
                {row.invoiceUrl && (
                  <a
                    href={row.invoiceUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-medium text-brand-600 hover:text-brand-700"
                  >
                    View invoice →
                  </a>
                )}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
