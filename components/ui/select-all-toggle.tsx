interface SelectAllToggleProps {
  /** How many of the listed items are currently selected. */
  selectedCount: number
  /** How many items the list shows. */
  total: number
  onSelectAll: () => void
  onClearAll: () => void
  /** What the items are, used in the button's accessible name. */
  noun?: string
}

/**
 * The row above a checkbox list: how many items are picked, and one button
 * that selects every listed item, or clears them once all are selected.
 * Renders nothing for an empty list, where there is nothing to select.
 */
export function SelectAllToggle({ selectedCount, total, onSelectAll, onClearAll, noun = 'items' }: SelectAllToggleProps) {
  if (total === 0) return null
  const allSelected = selectedCount >= total
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <span className="text-xs text-ink-500" aria-live="polite">
        {selectedCount} of {total} selected
      </span>
      <button
        type="button"
        onClick={allSelected ? onClearAll : onSelectAll}
        aria-label={allSelected ? `Clear all ${noun}` : `Select all ${noun}`}
        className="rounded px-1.5 py-1 text-xs font-medium text-brand-600 transition-colors hover:bg-brand-50 hover:text-brand-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        {allSelected ? 'Clear all' : 'Select all'}
      </button>
    </div>
  )
}
