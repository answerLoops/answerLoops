import { z } from 'zod'

/**
 * The workspace name: the organization's name, chosen at onboarding and
 * changeable in Settings, General. It is shown in the dashboard top bar, so it
 * is kept short enough to fit there on a laptop screen, and it is one line
 * of visible text. The same rule applies everywhere a name is saved. A name
 * stored before these rules existed is left as it is; only a new save is
 * checked.
 */
export const WORKSPACE_NAME_MAX = 48

// Characters a one-line name never needs: control characters (line breaks,
// tabs, NUL, DEL), the Unicode line and paragraph separators, and the
// direction override and isolate marks, which change how the text around
// them is displayed without being visible themselves.
const NOT_ONE_LINE = /[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]/u

export const workspaceNameSchema = z
  .string()
  .trim()
  .min(1, 'Type a name for your workspace.')
  .max(WORKSPACE_NAME_MAX, `Keep the workspace name to ${WORKSPACE_NAME_MAX} characters or fewer.`)
  .refine((name) => !NOT_ONE_LINE.test(name), 'Keep the workspace name on one line, without tabs or hidden characters.')
