'use client'

import { startTransition, useActionState, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { getDigestScheduleAction, updateDigestScheduleAction, type DigestActionResult } from '@/lib/actions/digest'
import { DIGEST_SEND_TIME_LABEL, type DigestDays, type DigestSchedule } from '@/lib/digest/schedule'

type Loaded = { schedule: DigestSchedule; canManage: boolean }

const DAY_OPTIONS: { value: DigestDays; label: string }[] = [
  { value: 'every_day', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
]

const SAVE_UNREACHABLE = 'We could not save the daily email settings. Check your connection and try again.'

/** Calls the server action, turning a network failure into a message instead of a crash. */
async function saveSchedule(prev: DigestActionResult | null, form: FormData): Promise<DigestActionResult> {
  try {
    return await updateDigestScheduleAction(prev, form)
  } catch {
    return { ok: false, error: SAVE_UNREACHABLE }
  }
}

/**
 * Settings, General: which days the daily email goes out. The send time is
 * the same for every workspace and is shown, not picked. Owners and admins
 * pick the days; members see the same choice read-only.
 */
export function DigestScheduleSection() {
  const [loaded, setLoaded] = useState<Loaded | null | 'failed'>(null)

  useEffect(() => {
    let cancelled = false
    getDigestScheduleAction()
      .then((result) => {
        if (cancelled) return
        setLoaded(result ? { schedule: result.schedule, canManage: result.canManage } : 'failed')
      })
      .catch(() => {
        if (!cancelled) setLoaded('failed')
      })
    return () => {
      cancelled = true
    }
  }, [])

  if (loaded === null) return <p className="text-sm text-gray-400">Loading…</p>
  if (loaded === 'failed') {
    return <p className="text-sm text-gray-600">We could not load the daily email settings. Refresh the page to try again.</p>
  }
  return <DigestScheduleForm loaded={loaded} />
}

function DigestScheduleForm({ loaded }: { loaded: Loaded }) {
  const [state, formAction, pending] = useActionState(saveSchedule, null)
  const [days, setDays] = useState<DigestDays>(loaded.schedule.days)
  // The result of the last save stays in `state`; hide it once something changes again.
  const [changedSinceSave, setChangedSinceSave] = useState(false)

  const readOnly = !loaded.canManage
  const showResult = state !== null && !changedSinceSave && !pending

  // Submitted from onSubmit rather than the form's `action` prop: React resets a
  // form after an `action` prop runs, which could leave these controlled
  // radios showing their first option while state still holds the saved value.
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (readOnly) return
    setChangedSinceSave(false)
    const fd = new FormData()
    fd.set('days', days)
    startTransition(() => formAction(fd))
  }

  return (
    <form
      onSubmit={submit}
      className="space-y-4 rounded-lg border border-gray-200 bg-white p-5"
    >
      <div>
        <h3 className="text-sm font-medium text-gray-900">Daily email</h3>
        <p className="mt-0.5 text-xs text-gray-500">
          One email a day with what needs attention. Sent only when there&apos;s something in it.
        </p>
      </div>

      <p className="text-sm text-gray-700">Sent at {DIGEST_SEND_TIME_LABEL}.</p>

      <fieldset>
        <legend className="mb-1 text-xs font-medium text-gray-700">Days</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {DAY_OPTIONS.map((option) => (
            <label
              key={option.value}
              className={`flex min-h-11 items-center gap-2 text-sm text-gray-800 sm:min-h-0 ${readOnly ? 'cursor-not-allowed text-gray-600' : 'cursor-pointer'}`}
            >
              <input
                type="radio"
                name="days"
                value={option.value}
                checked={days === option.value}
                disabled={readOnly}
                onChange={() => {
                  setDays(option.value)
                  setChangedSinceSave(true)
                }}
                className="h-4 w-4 accent-brand-600"
              />
              {option.label}
            </label>
          ))}
        </div>
      </fieldset>

      {readOnly ? (
        <p className="text-[0.6875rem] text-gray-600">Only owners and admins can change this.</p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" size="sm" disabled={pending} className="min-h-11 w-full sm:min-h-9 sm:w-auto">
            {pending ? 'Saving…' : 'Save'}
          </Button>
          {showResult && state.ok && (
            <p className="text-xs text-green-700" role="status">
              Saved
            </p>
          )}
        </div>
      )}

      {showResult && !state.ok && state.error && (
        <p className="break-words text-xs text-red-600" role="alert">
          {state.error}
        </p>
      )}
    </form>
  )
}
