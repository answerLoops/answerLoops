'use client'

import { useState } from 'react'
import { formatCents as dollars, type BillingOverage } from '@/lib/billing/overage'
import { PLANS } from '@/lib/billing/plans'

const INCLUDED = (PLANS.pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')
const BUDGET_LABEL = 'Monthly overage budget (USD)'
const STOP_LABEL = 'Stop answering when the budget is reached'

function Switch({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  onChange?: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={STOP_LABEL}
      disabled={disabled}
      onClick={() => onChange?.(!checked)}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
        checked ? 'bg-brand-600' : 'bg-gray-200'
      }`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : 'translate-x-0.5'}`}
      />
    </button>
  )
}

/**
 * The owner's monthly overage budget on Pro, with the stop. Read-only for
 * everyone else, and shown disabled during the trial, when there is no
 * overage to budget for.
 */
export function OverageBudgetCard({
  overage,
  isAppTrial,
  onSaved,
}: {
  overage: BillingOverage | null
  isAppTrial: boolean
  onSaved: () => void
}) {
  const [budget, setBudget] = useState(overage?.budgetCents != null ? String(overage.budgetCents / 100) : '')
  const [stop, setStop] = useState(overage?.stopAtBudget ?? false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!isAppTrial && !overage) return null

  const header = (
    <div>
      <h2 className="text-sm font-semibold text-gray-900">Overage budget</h2>
      <p className="mt-0.5 text-xs text-gray-500">
        Pro includes {INCLUDED} AI replies a month. Replies past that are billed at $5 per 100, on a separate invoice after the month ends.
      </p>
    </div>
  )

  if (isAppTrial || !overage) {
    return (
      <div className="rounded-xl border border-gray-200 bg-white p-6 space-y-4">
        {header}
        <p className="text-xs text-gray-500">Overage budgets are available once your trial ends.</p>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
            {BUDGET_LABEL}
            <input type="number" disabled className="w-full rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 text-sm sm:w-40" />
          </label>
          <div className="flex items-center gap-2">
            <Switch checked={false} disabled />
            <span className="text-xs text-gray-500">{STOP_LABEL}</span>
          </div>
        </div>
      </div>
    )
  }

  const hasBudget = budget.trim() !== ''

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/billing/overage-settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ budgetDollars: hasBudget ? Number(budget) : null, stopAtBudget: hasBudget && stop }),
      })
      const body = (await res.json().catch(() => ({}))) as { error?: string }
      if (!res.ok) {
        setError(body.error ?? 'Could not save the budget. Please try again.')
        return
      }
      onSaved()
    } catch {
      setError('Could not save the budget. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-6 space-y-4">
      {header}

      <p className="text-sm text-gray-900">
        {overage.overUnits.toLocaleString('en-US')} over · {dollars(overage.accruedCents)} so far · charged after the month ends
      </p>

      {overage.blockedBy === 'budget' && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
          {overage.hasPaymentMethod
            ? 'Automated replies are paused: this month’s overage reached your budget. Raise the budget or turn off the stop to resume, or they resume next month.'
            : 'Automated replies are paused until next month, or until you add a card.'}
        </p>
      )}

      {!overage.hasPaymentMethod && (
        <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Add a card to keep answering past {INCLUDED} AI replies a month.
        </p>
      )}

      {overage.overUnits > 0 && overage.budgetCents === null && (
        <p className="text-xs font-medium text-amber-700">Set a budget to control overage spend.</p>
      )}

      {overage.editable ? (
        <div className="space-y-3">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
            <label className="flex flex-col gap-1 text-xs font-medium text-gray-700">
              {BUDGET_LABEL}
              <input
                type="number"
                inputMode="numeric"
                min={0}
                step={1}
                placeholder="No budget"
                value={budget}
                onChange={(e) => {
                  setBudget(e.target.value)
                  if (e.target.value.trim() === '') setStop(false)
                }}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-900 focus:border-brand-500 focus:outline-none sm:w-40"
              />
            </label>
            <div className="flex items-center gap-2">
              <Switch checked={hasBudget && stop} disabled={!hasBudget} onChange={setStop} />
              <span className="text-xs text-gray-700">{STOP_LABEL}</span>
            </div>
          </div>
          <p className="text-xs text-gray-500">
            You get an email and a notification at 75%, 90% and 100% of the budget. With the stop off, replies keep going out past it.
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={save}
              disabled={saving}
              className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-60 transition-colors"
            >
              {saving ? 'Saving…' : 'Save budget'}
            </button>
            {error && <p className="text-xs text-red-600">{error}</p>}
          </div>
        </div>
      ) : (
        <div className="space-y-1 text-xs text-gray-600">
          <p>
            {overage.budgetCents === null ? 'No budget set' : `Budget: ${dollars(overage.budgetCents)} a month`}
            {overage.budgetCents !== null && (overage.stopAtBudget ? ' · Stops answering when reached' : ' · Keeps answering past it')}
          </p>
          <p className="text-gray-500">Only the workspace owner can change the budget.</p>
        </div>
      )}
    </div>
  )
}
