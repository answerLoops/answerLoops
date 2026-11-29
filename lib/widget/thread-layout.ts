import type { Message } from '@ag-ui/client'
import { SOURCE_LINKS_TOOL_NAME } from '@/lib/widget/genui'

/**
 * How the widget conversation spaces its messages and where reply avatars go.
 * Kept separate from the components so the rule can be tested on its own.
 *
 *  - The first message shown has no gap above it.
 *  - A message from the same speaker as the one before sits close to it.
 *  - A change of speaker gets a larger gap.
 *  - Consecutive assistant messages (a reply followed by its cards, or two
 *    replies with no visitor message between them) share one avatar, beside
 *    the first reply text in the run; the rest line up under it.
 *
 * Only messages the chat actually draws count: a visitor message, or an
 * assistant message with text or cards. Tool results and empty assistant
 * messages are invisible and do not break a run.
 */

export type Speaker = 'visitor' | 'assistant'
export type Gap = 'none' | 'same' | 'change'

export interface RowLayout {
  gap: Gap
  /** Show the avatar beside this message's reply text (the first text in an assistant run). */
  avatar: boolean
}

function hasText(m: Message): boolean {
  return typeof m.content === 'string' && m.content.trim() !== ''
}

/** Who a message appears to come from, or null when the chat draws nothing for it. */
export function speakerOf(m: Message): Speaker | null {
  if (m.role === 'user') return 'visitor'
  if (m.role !== 'assistant') return null
  // The Sources row is not a card: a reply with only that has nothing to show.
  const cards =
    'toolCalls' in m && Array.isArray(m.toolCalls)
      ? m.toolCalls.filter((call) => call.function?.name !== SOURCE_LINKS_TOOL_NAME).length
      : 0
  return hasText(m) || cards > 0 ? 'assistant' : null
}

/** The layout of each drawn message, keyed by message id. */
export function threadLayout(messages: readonly Message[]): Map<string, RowLayout> {
  const layout = new Map<string, RowLayout>()
  let previous: Speaker | null = null
  // Whether the current assistant run has shown its avatar yet.
  let runHasAvatar = false
  for (const m of messages) {
    const speaker = speakerOf(m)
    if (speaker === null) continue
    const gap: Gap = previous === null ? 'none' : previous === speaker ? 'same' : 'change'
    if (speaker !== 'assistant' || previous !== 'assistant') runHasAvatar = false
    const avatar = speaker === 'assistant' && !runHasAvatar && hasText(m)
    if (avatar) runHasAvatar = true
    layout.set(m.id, { gap, avatar })
    previous = speaker
  }
  return layout
}

/** The speaker of the last drawn message, for spacing what comes after the thread (typing dots, notices). */
export function lastSpeaker(messages: readonly Message[]): Speaker | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const speaker = speakerOf(messages[i])
    if (speaker) return speaker
  }
  return null
}

/** Tailwind margin for a gap. Literal class names, so the build keeps them. */
export const GAP_CLASS: Record<Gap, string> = {
  none: 'mt-0',
  same: 'mt-1.5',
  change: 'mt-4',
}
