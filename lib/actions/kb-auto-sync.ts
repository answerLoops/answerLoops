'use server'

import { z } from 'zod'
import { refresh } from 'next/cache'
import { requireOrgAccess } from '@/lib/auth/org'
import { isAutoSyncInterval } from '@/lib/kb/auto-sync-options'
import { setRepoSyncInterval, setNotionSyncInterval } from '@/lib/kb/auto-sync'

// "off" turns automatic sync off; otherwise one of the allowed day counts.
const Schema = z.object({
  kind: z.enum(['github_repo', 'notion']),
  repoId: z.coerce.number().int().positive().optional(),
  days: z.string(),
})

export async function setAutoSyncIntervalAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const parsed = Schema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: 'Invalid input' }
  const { kind, repoId, days: rawDays } = parsed.data

  const days = rawDays === 'off' ? null : Number(rawDays)
  if (days !== null && !isAutoSyncInterval(days)) return { error: 'Choose off, 5, 10 or 30 days' }

  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }

  let updated: boolean
  if (kind === 'github_repo') {
    if (!repoId) return { error: 'Invalid input' }
    updated = await setRepoSyncInterval(access.orgId, repoId, days)
  } else {
    updated = await setNotionSyncInterval(access.orgId, days)
  }
  if (!updated) return { error: 'Source not found' }

  refresh()
  return null
}
