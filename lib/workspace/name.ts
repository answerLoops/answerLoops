import { z } from 'zod'

/**
 * The workspace name: the organization's name, chosen at onboarding and
 * changeable in Settings, General. It is shown in the dashboard top bar, so it
 * is kept short enough to fit there on a laptop screen. The same rule applies
 * everywhere a name is saved. A name stored before this limit existed is left
 * as it is; only a new save is checked.
 */
export const WORKSPACE_NAME_MAX = 48

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, 'Type a name for your workspace.')
  .max(WORKSPACE_NAME_MAX, `Keep the workspace name to ${WORKSPACE_NAME_MAX} characters or fewer.`)
