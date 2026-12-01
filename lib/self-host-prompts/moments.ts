/**
 * The occasional prompts owners and admins see on self-hosted installs, only
 * after the product has done something useful: a request to star the
 * repository, and later a request to share feedback.
 *
 * Pure rules, no database or session, so they can be tested directly and
 * shared by the server actions, the dashboard card and the /go redirect.
 */

/** Every moment a prompt can be shown at, in the order they can happen. */
export const PROMPT_MOMENTS = ['first_answer', 'milestone_25', 'milestone_50'] as const
export type PromptMoment = (typeof PROMPT_MOMENTS)[number]

/** The two separate asks. Each keeps its own answers, so declining one never silences the other. */
export const PROMPT_ASKS = ['star', 'feedback'] as const
export type PromptAsk = (typeof PROMPT_ASKS)[number]

/** Which ask each moment makes. */
export const MOMENT_ASK: Readonly<Record<PromptMoment, PromptAsk>> = {
  first_answer: 'star',
  milestone_25: 'star',
  milestone_50: 'feedback',
}

/** "Not now" hides that ask for this long. */
export const PROMPT_SNOOZE_DAYS = 60
const SNOOZE_MS = PROMPT_SNOOZE_DAYS * 24 * 60 * 60 * 1000

/** AI-answered question counts that earn a dashboard card, lowest first. */
export const PROMPT_MILESTONES: readonly { threshold: number; moment: PromptMoment }[] = [
  { threshold: 25, moment: 'milestone_25' },
  { threshold: 50, moment: 'milestone_50' },
]

export function isPromptMoment(value: unknown): value is PromptMoment {
  return typeof value === 'string' && (PROMPT_MOMENTS as readonly string[]).includes(value)
}

export function isPromptAsk(value: unknown): value is PromptAsk {
  return typeof value === 'string' && (PROMPT_ASKS as readonly string[]).includes(value)
}

/** Position of a moment in PROMPT_MOMENTS; -1 for no moment. */
export function momentRank(moment: string | null | undefined): number {
  return moment ? (PROMPT_MOMENTS as readonly string[]).indexOf(moment) : -1
}

/** Every milestone a count has reached, highest first. */
export function milestonesReached(answered: number): PromptMoment[] {
  return PROMPT_MILESTONES.filter((m) => answered >= m.threshold)
    .map((m) => m.moment)
    .reverse()
}

/** The threshold behind a milestone moment, or null for a moment that is not one. */
export function milestoneThreshold(moment: PromptMoment): number | null {
  return PROMPT_MILESTONES.find((m) => m.moment === moment)?.threshold ?? null
}

/** A person's answers to one ask. */
export interface PromptStateRow {
  snoozedAt: Date | null
  dismissedAt: Date | null
  clickedAt: Date | null
  lastMoment: string | null
}

/** A person's answers to each ask; an ask they have never been shown is null. */
export type PromptStates = Record<PromptAsk, PromptStateRow | null>

export type PromptRole = 'owner' | 'admin' | 'member'

/**
 * Whether a person may be shown the prompt for `moment` right now, given
 * their answers to that moment's ask.
 *
 * - owners and admins only;
 * - never again after "Don't ask again" or after following that ask's link;
 * - nothing from that ask for 60 days after "Not now";
 * - a moment is shown at most once: once a person has been shown (or has
 *   answered) one moment of an ask, only a later moment of it can appear.
 */
export function isPromptEligible(
  state: PromptStateRow | null,
  role: PromptRole,
  moment: PromptMoment,
  now: Date = new Date(),
): boolean {
  if (role !== 'owner' && role !== 'admin') return false
  if (!state) return true
  if (state.dismissedAt || state.clickedAt) return false
  if (state.snoozedAt && now.getTime() - state.snoozedAt.getTime() < SNOOZE_MS) return false
  return momentRank(moment) > momentRank(state.lastMoment)
}

/**
 * The one dashboard card to show for `answered` questions: the highest
 * milestone reached whose ask this person may still be shown, or null. Only
 * one card is ever chosen, so two prompts never share the screen.
 */
export function pickMilestonePrompt(
  answered: number,
  states: PromptStates,
  role: PromptRole,
  now: Date = new Date(),
): PromptMoment | null {
  for (const moment of milestonesReached(answered)) {
    if (isPromptEligible(states[MOMENT_ASK[moment]], role, moment, now)) return moment
  }
  return null
}
