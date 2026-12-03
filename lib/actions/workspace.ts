'use server'

import { requireOrgAccess } from '@/lib/auth/org'
import { getOrg } from '@/lib/db/queries/orgs'

const NAME_ADMIN_ROLES = ['owner', 'admin'] as const

/**
 * The workspace name for Settings, General, and whether the signed-in member
 * may change it. Anyone in the workspace can read it; owners and admins can
 * rename it through updateWorkspaceNameAction.
 */
export async function getWorkspaceNameAction(): Promise<{ name: string; canManage: boolean } | null> {
  const access = await requireOrgAccess()
  if (!access.ok) return null
  const org = await getOrg(access.orgId)
  if (!org) return null
  return { name: org.name, canManage: (NAME_ADMIN_ROLES as readonly string[]).includes(access.role) }
}
