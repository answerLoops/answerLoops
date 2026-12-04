'use client'

import { startTransition, useActionState, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { getDigestScheduleAction, updateDigestScheduleAction, type DigestActionResult } from '@/lib/actions/digest'
import type { DigestDays, DigestSchedule } from '@/lib/digest/schedule'

type Loaded = { schedule: DigestSchedule; canManage: boolean; timeZones: string[] }

const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
const DAY_OPTIONS: { value: DigestDays; label: string }[] = [
  { value: 'every_day', label: 'Every day' },
  { value: 'weekdays', label: 'Weekdays' },
]

const SAVE_UNREACHABLE = 'We could not save the daily email settings. Check your connection and try again.'

function hourLabel(hour: number): string {
  return `${String(hour).padStart(2, '0')}:00`
}

/** Calls the server action, turning a network failure into a message instead of a crash. */
async function saveSchedule(prev: DigestActionResult | null, form: FormData): Promise<DigestActionResult> {
  try {
    return await updateDigestScheduleAction(prev, form)
  } catch {
    return { ok: false, error: SAVE_UNREACHABLE }
  }
}

/**
 * Settings, General: when the daily email goes out. Owners and admins pick the
 * hour, time zone and days; members see the same values read-only. The time
 * zone list comes from the server, so the picker offers exactly what the
 * server accepts.
 */
export function DigestScheduleSection() {
  const [loaded, setLoaded] = useState<Loaded | null | 'failed'>(null)

  useEffect(() => {
    let cancelled = false
    getDigestScheduleAction()
      .then((result) => {
        if (cancelled) return
        setLoaded(result ? { schedule: result.schedule, canManage: result.canManage, timeZones: result.timeZones } : 'failed')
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
  const [hour, setHour] = useState(String(loaded.schedule.hour))
  const [timeZone, setTimeZone] = useState(loaded.schedule.timeZone)
  const [days, setDays] = useState<DigestDays>(loaded.schedule.days)
  // The result of the last save stays in `state`; hide it once something changes again.
  const [changedSinceSave, setChangedSinceSave] = useState(false)

  const readOnly = !loaded.canManage
  // Keep the saved zone selectable even if the server list no longer has it.
  const zones = loaded.timeZones.includes(loaded.schedule.timeZone)
    ? loaded.timeZones
    : [loaded.schedule.timeZone, ...loaded.timeZones]
  const showResult = state !== null && !changedSinceSave && !pending

  const selectClass =
    'min-h-11 w-full min-w-0 rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm disabled:bg-gray-50 disabled:text-gray-600 focus:border-brand-500 focus:outline-none sm:min-h-9'

  // Submitted from onSubmit rather than the form's `action` prop: React resets a
  // form after an `action` prop runs, which could leave these controlled
  // selects showing their first option while state still holds the saved value.
  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (readOnly) return
    setChangedSinceSave(false)
    const fd = new FormData()
    fd.set('hour', hour)
    fd.set('timeZone', timeZone)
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

      <div className="flex flex-wrap gap-4">
        <div className="min-w-0 flex-1 basis-32">
          <label htmlFor="digest-hour" className="mb-1 block text-xs font-medium text-gray-700">
            Send at
          </label>
          <select
            id="digest-hour"
            name="hour"
            value={hour}
            disabled={readOnly}
            onChange={(e) => {
              setHour(e.target.value)
              setChangedSinceSave(true)
            }}
            className={selectClass}
          >
            {HOURS.map((h) => (
              <option key={h} value={String(h)}>
                {hourLabel(h)}
              </option>
            ))}
          </select>
        </div>
        <div className="min-w-0 flex-[2] basis-48">
          <label htmlFor="digest-time-zone" className="mb-1 block text-xs font-medium text-gray-700">
            Time zone
          </label>
          <select
            id="digest-time-zone"
            name="timeZone"
            value={timeZone}
            disabled={readOnly}
            onChange={(e) => {
              setTimeZone(e.target.value)
              setChangedSinceSave(true)
            }}
            className={selectClass}
          >
            {zones.map((zone) => (
              <option key={zone} value={zone}>
                {zone}
              </option>
            ))}
          </select>
        </div>
      </div>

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
