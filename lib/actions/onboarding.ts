'use server'

import { z } from 'zod'
import { unstable_update } from '@/auth'
import { requireOrgAccess } from '@/lib/auth/org'
import { updateOrgName, setOrgOnboarded } from '@/lib/db/queries/orgs'
import { workspaceNameSchema } from '@/lib/workspace/name'

// Used by onboarding and by Settings, General, so a name is checked the same
// way wherever it is saved.
const NameSchema = z.object({
  name: workspaceNameSchema,
})

export async function updateWorkspaceNameAction(
  _prevState: unknown,
  formData: FormData
): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  const parsed = NameSchema.safeParse(Object.fromEntries(formData))
  if (!parsed.success) return { error: parsed.error.issues[0].message }

  await updateOrgName(orgId, parsed.data.name)
  return null
}

// Called directly from a client onClick handler (not a <form action>), so
// redirect()'s throw-based navigation never reaches the browser — it's
// only intercepted when Next dispatches the action itself. Return a plain
// result instead and let the caller navigate with router.push.
export async function completeOnboardingAction(): Promise<{ error?: string } | null> {
  const access = await requireOrgAccess(['owner', 'admin'])
  if (!access.ok) return { error: access.error }
  const orgId = access.orgId

  await setOrgOnboarded(orgId)
  // Stamp the JWT so a future DB wipe won't force the user back through onboarding.
  await unstable_update({ onboarded: true })
  return null
}
