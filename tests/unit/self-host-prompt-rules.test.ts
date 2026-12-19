import { describe, expect, it } from 'vitest'
import {
  MOMENT_ASK,
  PROMPT_MOMENTS,
  PROMPT_SNOOZE_DAYS,
  isPromptAsk,
  isPromptEligible,
  isPromptMoment,
  milestoneThreshold,
  milestonesReached,
  momentRank,
  pickMilestonePrompt,
  type PromptStateRow,
  type PromptStates,
} from '@/lib/self-host-prompts/moments'
import { PROMPT_TARGET_URLS, formatStarCount, promptCopy, promptHref } from '@/lib/self-host-prompts/copy'
import { GITHUB_URL } from '@/lib/site'

// The self-hosted prompts' rules (lib/self-host-prompts/moments.ts): who may
// see them, for how long "Not now" hides an ask, which answered-question
// counts earn a card, and that the star and feedback asks keep separate answers.

const NOW = new Date('2026-12-01T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 24 * 60 * 60 * 1000)
const state = (overrides: Partial<PromptStateRow> = {}): PromptStateRow => ({
  snoozedAt: null,
  dismissedAt: null,
  clickedAt: null,
  lastMoment: null,
  ...overrides,
})
const states = (overrides: Partial<PromptStates> = {}): PromptStates => ({ star: null, feedback: null, ...overrides })

describe('isPromptEligible: roles', () => {
  it.each(['owner', 'admin'] as const)('shows to an %s who has never seen it', (role) => {
    expect(isPromptEligible(null, role, 'first_answer', NOW)).toBe(true)
    expect(isPromptEligible(state(), role, 'milestone_25', NOW)).toBe(true)
  })

  it('never shows to a member', () => {
    expect(isPromptEligible(null, 'member', 'first_answer', NOW)).toBe(false)
    expect(isPromptEligible(state(), 'member', 'milestone_50', NOW)).toBe(false)
  })
})

describe('isPromptEligible: answers', () => {
  it('is 60 days of quiet after "Not now"', () => {
    expect(PROMPT_SNOOZE_DAYS).toBe(60)
    expect(isPromptEligible(state({ snoozedAt: daysAgo(1) }), 'owner', 'milestone_25', NOW)).toBe(false)
    expect(isPromptEligible(state({ snoozedAt: daysAgo(59.9) }), 'owner', 'milestone_25', NOW)).toBe(false)
    expect(isPromptEligible(state({ snoozedAt: daysAgo(60) }), 'owner', 'milestone_25', NOW)).toBe(true)
    expect(isPromptEligible(state({ snoozedAt: daysAgo(400) }), 'owner', 'milestone_25', NOW)).toBe(true)
  })

  it('is permanent after "Don\'t ask again", however long ago', () => {
    expect(isPromptEligible(state({ dismissedAt: daysAgo(1000) }), 'owner', 'milestone_50', NOW)).toBe(false)
  })

  it('is permanent after following the link, however long ago', () => {
    expect(isPromptEligible(state({ clickedAt: daysAgo(1000) }), 'admin', 'milestone_25', NOW)).toBe(false)
  })

  it('never shows the same moment twice, or an earlier one', () => {
    const seen = state({ lastMoment: 'milestone_25', snoozedAt: daysAgo(90) })
    expect(isPromptEligible(seen, 'owner', 'first_answer', NOW)).toBe(false)
    expect(isPromptEligible(seen, 'owner', 'milestone_25', NOW)).toBe(false)
  })

  it('lets the 25 card through after the first-answer toast was shown', () => {
    expect(isPromptEligible(state({ lastMoment: 'first_answer' }), 'owner', 'milestone_25', NOW)).toBe(true)
  })
})

describe('milestones', () => {
  it('reaches nothing below 25 answered questions', () => {
    expect(milestonesReached(0)).toEqual([])
    expect(milestonesReached(24)).toEqual([])
  })

  it('reaches 25 from 25, and both from 50 (highest first)', () => {
    expect(milestonesReached(25)).toEqual(['milestone_25'])
    expect(milestonesReached(49)).toEqual(['milestone_25'])
    expect(milestonesReached(50)).toEqual(['milestone_50', 'milestone_25'])
    expect(milestonesReached(10_000)).toEqual(['milestone_50', 'milestone_25'])
  })

  it('knows each threshold, and that the first answer is not a milestone', () => {
    expect(milestoneThreshold('milestone_25')).toBe(25)
    expect(milestoneThreshold('milestone_50')).toBe(50)
    expect(milestoneThreshold('first_answer')).toBeNull()
  })

  it('makes the star ask at 25 and the feedback ask at 50', () => {
    expect(MOMENT_ASK).toEqual({ first_answer: 'star', milestone_25: 'star', milestone_50: 'feedback' })
  })
})

describe('pickMilestonePrompt: one card at a time', () => {
  it('shows nothing below 25', () => {
    expect(pickMilestonePrompt(24, states(), 'owner', NOW)).toBeNull()
  })

  it('shows the star card from 25 and the feedback card from 50', () => {
    expect(pickMilestonePrompt(25, states(), 'owner', NOW)).toBe('milestone_25')
    expect(pickMilestonePrompt(50, states(), 'owner', NOW)).toBe('milestone_50')
  })

  it('still offers feedback once to someone who dismissed or clicked the star', () => {
    expect(pickMilestonePrompt(60, states({ star: state({ dismissedAt: daysAgo(1) }) }), 'owner', NOW)).toBe('milestone_50')
    expect(pickMilestonePrompt(60, states({ star: state({ clickedAt: daysAgo(1) }) }), 'owner', NOW)).toBe('milestone_50')
    expect(pickMilestonePrompt(60, states({ star: state({ snoozedAt: daysAgo(1) }) }), 'owner', NOW)).toBe('milestone_50')
  })

  it('still offers the star once to someone who answered the feedback card', () => {
    const fb = state({ dismissedAt: daysAgo(1), lastMoment: 'milestone_50' })
    expect(pickMilestonePrompt(60, states({ feedback: fb }), 'owner', NOW)).toBe('milestone_25')
  })

  it('shows nothing once both asks are answered', () => {
    const both = states({
      star: state({ clickedAt: daysAgo(1), lastMoment: 'milestone_25' }),
      feedback: state({ snoozedAt: daysAgo(1), lastMoment: 'milestone_50' }),
    })
    expect(pickMilestonePrompt(500, both, 'owner', NOW)).toBeNull()
  })

  it('shows nothing to a member', () => {
    expect(pickMilestonePrompt(500, states(), 'member', NOW)).toBeNull()
  })
})

describe('moments and asks', () => {
  it('are fixed allowlists', () => {
    expect(PROMPT_MOMENTS).toEqual(['first_answer', 'milestone_25', 'milestone_50'])
    for (const m of PROMPT_MOMENTS) expect(isPromptMoment(m)).toBe(true)
    for (const bad of ['', 'sidebar', 'milestone_100', 'MILESTONE_25', 'https://evil.example', null, undefined, 3]) {
      expect(isPromptMoment(bad)).toBe(false)
    }
    expect(isPromptAsk('star')).toBe(true)
    expect(isPromptAsk('feedback')).toBe(true)
    for (const bad of ['', 'docs', 'Star', '../star', null]) expect(isPromptAsk(bad)).toBe(false)
  })

  it('ranks moments in the order they can happen', () => {
    expect(momentRank(null)).toBe(-1)
    expect(momentRank('first_answer')).toBeLessThan(momentRank('milestone_25'))
    expect(momentRank('milestone_25')).toBeLessThan(momentRank('milestone_50'))
  })
})

describe('copy and destinations', () => {
  it('words each moment', () => {
    expect(promptCopy('first_answer')).toMatchObject({ title: 'Your first AI answer is out', cta: 'Star on GitHub' })
    expect(promptCopy('milestone_25')).toMatchObject({ title: '25 questions answered by AI', cta: 'Star on GitHub' })
    expect(promptCopy('milestone_50')).toMatchObject({ title: '50 questions answered by AI', cta: 'Share feedback' })
    expect(promptCopy('milestone_50').body).toMatch(/what’s working and what isn’t/)
  })

  it('links each moment through its own tracked redirect', () => {
    expect(promptHref('first_answer')).toBe('/go/star?m=first_answer')
    expect(promptHref('milestone_25')).toBe('/go/star?m=milestone_25')
    expect(promptHref('milestone_50')).toBe('/go/feedback?m=milestone_50')
  })

  it('sends each ask to one fixed URL on the project repository', () => {
    expect(PROMPT_TARGET_URLS).toEqual({
      star: GITHUB_URL,
      feedback: `${GITHUB_URL}/discussions/new?category=ideas-feedback`,
    })
  })

  it('offers no reward and adds no guilt', () => {
    for (const m of PROMPT_MOMENTS) {
      const { title, body } = promptCopy(m)
      expect(`${title} ${body}`).not.toMatch(/unlock|reward|free|please|support us|sorry|owe/i)
    }
  })

  it('formats the star count', () => {
    expect(formatStarCount(1)).toBe('1 star')
    expect(formatStarCount(12345)).toBe('12,345 stars')
  })
})
