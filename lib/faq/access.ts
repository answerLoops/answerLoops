/**
 * Who may generate, publish and discard the workspace FAQ. Any member can read
 * it; changing what the workspace serves is for owners and admins.
 */
export const FAQ_MANAGER_ROLES = ['owner', 'admin'] as const

/** HTTP status for a failed requireOrgAccess: signed out is 401, wrong role 403. */
export function faqAccessStatus(error: string): number {
  return error === 'Unauthorized' ? 401 : 403
}
