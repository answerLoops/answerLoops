import { describe, expect, it, vi } from 'vitest'
import { figuresGrounded, figuresIn, knowledgeBaseFigures } from '@/lib/widget/figures'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { GENUI_TOOL_NAMES } from '@/lib/widget/genui'

/**
 * Figures in widget cards come only from the knowledge base
 * (lib/widget/figures.ts and its use in lib/widget/genui-tools.ts): the same
 * number written any way matches, a different number never does, text without
 * figures passes, and a card with an invented figure is refused so only the
 * text answer is shown.
 */

const KB = [
  'The Pro plan costs 1428 per year and includes 25 seats.',
  'Uptime is 99.9 percent. Every plan starts with a 14 day trial.',
  'Discounts of 5% apply to annual plans. Version 1.5 adds exports.',
].join('\n')

describe('figuresIn', () => {
  it('reads a number with its separators as one figure, without currency, unit or case', () => {
    expect(figuresIn('$1,428')).toEqual(['1428'])
    expect(figuresIn('1 428 USD')).toEqual(['1428'])
    expect(figuresIn('1\u00a0428 per year')).toEqual(['1428'])
    expect(figuresIn('99.9%')).toEqual(['99.9'])
    expect(figuresIn('14 Days and 25 seats')).toEqual(['14', '25'])
  })

  it('finds nothing in text without numbers', () => {
    expect(figuresIn('The Pro plan')).toEqual([])
    expect(figuresIn('')).toEqual([])
  })

  it('does not merge a number with too many digits after a comma into a thousands figure', () => {
    expect(figuresIn('1,4280')).toEqual(['1', '4280'])
  })
})

describe('figuresGrounded', () => {
  it('matches the same number however it is written', () => {
    for (const value of ['$1,428', '1428', '1 428', '1,428/yr', 'USD 1,428']) {
      expect(figuresGrounded([value], KB), value).toBe(true)
    }
    expect(figuresGrounded(['5 percent'], KB)).toBe(true) // the knowledge base says 5%
    expect(figuresGrounded(['99.9%'], KB)).toBe(true) // the knowledge base says 99.9 percent
  })

  it('never matches a different number: 14 is not 140, and 1.5 is not 15', () => {
    expect(figuresGrounded(['14 days'], KB)).toBe(true)
    expect(figuresGrounded(['140 days'], KB)).toBe(false)
    expect(figuresGrounded(['1.5'], KB)).toBe(true)
    expect(figuresGrounded(['15'], KB)).toBe(false)
    expect(figuresGrounded(['99.95%'], KB)).toBe(false)
  })

  it('fails when an invented price is anywhere in the values', () => {
    expect(figuresGrounded(['Pro plan', '$1,428', '$2,000'], KB)).toBe(false)
  })

  it('passes text with no figures', () => {
    expect(figuresGrounded(['Pro plan', 'Contact sales'], KB)).toBe(true)
    expect(figuresGrounded([], KB)).toBe(true)
  })

  it('takes the knowledge base as text or as a set read once', () => {
    const set = knowledgeBaseFigures(KB)
    expect(figuresGrounded(['$1,428'], set)).toBe(true)
    expect(figuresGrounded(['$2,000'], set)).toBe(false)
  })

  it('reads a spaced number in the knowledge base both as one figure and as its parts', () => {
    const set = knowledgeBaseFigures('Response time is 1 428 ms between step 1 and step 2.')
    expect(set.has('1428')).toBe(true)
    expect(set.has('428')).toBe(true)
  })
})

describe('cards with figures', () => {
  type Exec = (input: unknown, ctx?: unknown) => Promise<unknown>
  const tools = buildGenuiTools(KB)
  const run = (name: string, input: unknown) => (tools as unknown as Record<string, { execute: Exec }>)[name].execute(input)

  it('show a steps card whose figures are in the knowledge base, and refuse one with an invented figure', async () => {
    const good = { title: 'Start your trial', steps: [{ title: 'Sign up' }, { title: 'Use it for 14 days', detail: 'Up to 25 seats' }] }
    expect(await run(GENUI_TOOL_NAMES.steps, good)).toEqual({ ok: true, data: good })
    const bad = { title: 'Start your trial', steps: [{ title: 'Sign up' }, { title: 'Use it for 30 days' }] }
    expect(await run(GENUI_TOOL_NAMES.steps, bad)).toEqual({ ok: false })
  })

  it('refuse a callout with an invented price', async () => {
    expect(await run(GENUI_TOOL_NAMES.callout, { tone: 'info', title: 'Pricing', body: 'Pro costs $1,428 a year.' })).toMatchObject({ ok: true })
    expect(await run(GENUI_TOOL_NAMES.callout, { tone: 'info', title: 'Pricing', body: 'Pro costs $999 a year.' })).toEqual({ ok: false })
  })

  it('refuse choices with an invented figure', async () => {
    const options = [{ label: 'Pro ($1,428)' }, { label: 'Starter' }]
    expect(await run(GENUI_TOOL_NAMES.choices, { prompt: 'Which plan?', options })).toMatchObject({ ok: true })
    expect(await run(GENUI_TOOL_NAMES.choices, { prompt: 'Which plan?', options: [{ label: 'Pro ($1,500)' }, { label: 'Starter' }] })).toEqual({ ok: false })
  })

  it('refuse a link card whose title or description has an invented figure, even with a grounded link', async () => {
    const t = buildGenuiTools(`${KB}\nPricing: https://acme.test/pricing`)
    const exec = (t as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.linkCard].execute
    expect(await exec({ title: 'Pricing', description: 'From $1,428 a year', url: 'https://acme.test/pricing' })).toMatchObject({ ok: true })
    expect(await exec({ title: 'Pricing', description: 'From $99 a year', url: 'https://acme.test/pricing' })).toEqual({ ok: false })
  })

  it('refuse a contact card whose message has an invented figure, and still check its values the usual way', async () => {
    const t = buildGenuiTools(`${KB}\nEmail support@acme.test`)
    const exec = (t as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.contact].execute
    const options = [{ kind: 'email', label: 'Email', value: 'support@acme.test' }]
    expect(await exec({ message: 'We reply within 14 days', options })).toMatchObject({ ok: true })
    expect(await exec({ message: 'We reply within 2 hours', options })).toEqual({ ok: false })
  })

  it('drop a follow-up question with an invented figure on its own, before the answerability check', async () => {
    const ground = vi.fn(async (labels: string[]) => labels)
    const t = buildGenuiTools(KB, { followUps: { ground } })
    const exec = (t as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.followUps].execute
    const out = await exec(
      { questions: [{ label: 'Is the trial 14 days?' }, { label: 'Is the trial 30 days?' }, { label: 'How many seats?' }] },
      {}
    )
    expect(ground).toHaveBeenCalledWith(['Is the trial 14 days?', 'How many seats?'])
    expect(out).toEqual({ ok: true, data: { questions: [{ label: 'Is the trial 14 days?' }, { label: 'How many seats?' }] } })
  })

  it('tell the assistant, for every card, that numbers must come from the knowledge base', () => {
    const t = buildGenuiTools(KB, { followUps: { ground: async (l) => l } })
    for (const [name, tool] of Object.entries(t)) {
      expect((tool as { description: string }).description, name).toMatch(/number in the card .* must appear in the knowledge base context/)
    }
  })
})
