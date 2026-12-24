'use client'

import { useEffect, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { getWorkspaceNameAction } from '@/lib/actions/workspace'
import { updateWorkspaceNameAction } from '@/lib/actions/onboarding'
import { WORKSPACE_NAME_MAX } from '@/lib/workspace/name'

type Loaded = { name: string; canManage: boolean }

/**
 * Settings, General: the workspace name shown in the dashboard top bar. Owners
 * and admins can rename it at any time; members see it read-only. The server
 * checks the name again (1 to 48 characters after trimming), so the input's
 * own cap is only a convenience.
 */
export function WorkspaceNameSection() {
  const router = useRouter()
  const [loaded, setLoaded] = useState<Loaded | null | 'failed'>(null)
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    let cancelled = false
    getWorkspaceNameAction()
      .then((result) => {
        if (cancelled) return
        setLoaded(result ?? 'failed')
        if (result) setValue(result.name)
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
    return <p className="text-sm text-gray-600">We could not load the workspace name. Refresh the page to try again.</p>
  }

  // Spaces at either end are not a change, and an empty name cannot be saved.
  const canSave = value.trim() !== loaded.name && value.trim().length > 0

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!loaded || loaded === 'failed' || !canSave) return
    const current = loaded
    setError(null)
    setNote(null)
    const fd = new FormData()
    fd.set('name', value)
    startTransition(async () => {
      try {
        const result = await updateWorkspaceNameAction(null, fd)
        if (result?.error) {
          setError(result.error)
          return
        }
        const saved = value.trim()
        setLoaded({ ...current, name: saved })
        setValue(saved)
        setNote('Saved. The top bar now shows the new name.')
        router.refresh()
      } catch {
        setError('We could not save the name. Check your connection and try again.')
      }
    })
  }

  return (
    <form onSubmit={submit} className="space-y-2 rounded-lg border border-gray-200 bg-white p-5">
      <label htmlFor="workspace-name" className="block text-sm font-medium text-gray-900">
        Workspace name
      </label>
      <p className="text-xs text-gray-500">Your organization&rsquo;s name. Everyone in the workspace sees it at the top of the dashboard.</p>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <input
          id="workspace-name"
          name="name"
          type="text"
          value={value}
          onChange={(e) => {
            setValue(e.target.value)
            setNote(null)
          }}
          maxLength={WORKSPACE_NAME_MAX}
          readOnly={!loaded.canManage}
          autoComplete="organization"
          className="min-h-11 w-full min-w-0 rounded-lg border border-gray-300 px-3 py-2 text-sm read-only:bg-gray-50 read-only:text-gray-600 focus:border-brand-500 focus:outline-none sm:min-h-9 sm:max-w-sm"
        />
        {loaded.canManage && (
          <Button type="submit" size="sm" disabled={!canSave || pending} className="min-h-11 w-full sm:min-h-9 sm:w-auto">
            {pending ? 'Saving…' : 'Save name'}
          </Button>
        )}
      </div>
      {loaded.canManage ? (
        <p className="text-[0.6875rem] text-gray-400">Up to {WORKSPACE_NAME_MAX} characters.</p>
      ) : (
        <p className="text-[0.6875rem] text-gray-600">Only owners and admins can change this.</p>
      )}
      {error && (
        <p className="break-words text-xs text-red-600" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="text-xs text-green-700" role="status">
          {note}
        </p>
      )}
    </form>
  )
}
