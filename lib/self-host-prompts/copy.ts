import { GITHUB_URL } from '@/lib/site'
import { MOMENT_ASK, milestoneThreshold, type PromptAsk, type PromptMoment } from './moments'

/**
 * Words and destinations for the self-hosted prompts. Warm and short: say
 * what happened and ask for one small thing. No reward is offered and nothing
 * is held back from anyone who says no.
 */

/** Where each ask's link finally lands. Fixed: the /go redirect sends people nowhere else. */
export const PROMPT_TARGET_URLS: Readonly<Record<PromptAsk, string>> = {
  star: GITHUB_URL,
  // A new post in the repository's existing "Ideas & Feedback" discussion category.
  feedback: `${GITHUB_URL}/discussions/new?category=ideas-feedback`,
}

export interface PromptCopy {
  title: string
  body: string
  /** The link's label. */
  cta: string
  /** Accessible name for the whole prompt. */
  label: string
}

export function promptCopy(moment: PromptMoment): PromptCopy {
  if (moment === 'first_answer') {
    return {
      title: 'Your first AI answer is out',
      body: 'If answerLoops is useful to you, a star on GitHub helps other teams find it.',
      cta: 'Star on GitHub',
      label: 'Star answerLoops on GitHub',
    }
  }
  const title = `${(milestoneThreshold(moment) ?? 0).toLocaleString('en-US')} questions answered by AI`
  if (MOMENT_ASK[moment] === 'feedback') {
    return {
      title,
      body: 'You’ve been running answerLoops for a while. We’d love to hear what’s working and what isn’t.',
      cta: 'Share feedback',
      label: 'Share feedback on answerLoops',
    }
  }
  return {
    title,
    body: 'If answerLoops is saving your team time, a star on GitHub helps other teams find it.',
    cta: 'Star on GitHub',
    label: 'Star answerLoops on GitHub',
  }
}

/** The tracked link a prompt sends people through: counts the click, then opens the fixed destination. */
export function promptHref(moment: PromptMoment): string {
  return `/go/${MOMENT_ASK[moment]}?m=${encodeURIComponent(moment)}`
}

/** "1,234 stars", for the count shown beside the star link. */
export function formatStarCount(count: number): string {
  return `${count.toLocaleString('en-US')} ${count === 1 ? 'star' : 'stars'}`
}
