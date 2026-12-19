// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { TimelineCard } from '@/app/widget/[widgetToken]/genui-cards'
import { GENUI_TOOL_NAMES, parseGenuiResult, timelineSchema } from '@/lib/widget/genui'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { buildWidgetInstructions } from '@/lib/widget/instructions'

/**
 * The timeline card (#660): its shape (a title and 3 to 6 stages, an optional
 * current stage that must be one of them), the server tool (plain text, figures
 * from the knowledge base), the card (one vertical list; earlier stages done,
 * the current one highlighted with a visible "Now" and announced, later ones
 * quieter), and the assistant guidance telling it apart from steps.
 */

const stages = [
  { label: 'Submitted', detail: 'Your request reaches the review queue.' },
  { label: 'In review', detail: 'A reviewer checks it within 2 business days.' },
  { label: 'Approved', detail: 'You get an email and the change goes live.' },
]
const data = { title: 'How a request is reviewed', stages }
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ label: `Stage ${i + 1}`, detail: 'Something happens.' }))

describe('timelineSchema', () => {
  it('takes a title and 3 to 6 stages, with or without a current stage', () => {
    expect(timelineSchema.safeParse(data).success).toBe(true)
    expect(timelineSchema.safeParse({ title: 't', stages: many(6) }).success).toBe(true)
    expect(timelineSchema.safeParse({ ...data, current: 1 }).success).toBe(true)
    expect(timelineSchema.safeParse({ ...data, current: 3 }).success).toBe(true)
  })

  it('refuses fewer than 3 or more than 6 stages, an empty label or description, or a missing title', () => {
    expect(timelineSchema.safeParse({ title: 't', stages: many(2) }).success).toBe(false)
    expect(timelineSchema.safeParse({ title: 't', stages: many(7) }).success).toBe(false)
    expect(timelineSchema.safeParse({ title: 't', stages: [{ label: ' ', detail: 'd' }, ...many(2)] }).success).toBe(false)
    expect(timelineSchema.safeParse({ title: 't', stages: [{ label: 'l', detail: '' }, ...many(2)] }).success).toBe(false)
    expect(timelineSchema.safeParse({ title: '', stages: many(3) }).success).toBe(false)
  })

  it('refuses a current stage that is not one of the stages', () => {
    expect(timelineSchema.safeParse({ ...data, current: 0 }).success).toBe(false)
    expect(timelineSchema.safeParse({ ...data, current: 4 }).success).toBe(false)
    expect(timelineSchema.safeParse({ ...data, current: 1.5 }).success).toBe(false)
  })

  it('draws nothing from a result that is refused or the wrong shape', () => {
    expect(parseGenuiResult(JSON.stringify({ ok: true, data }), timelineSchema)).toEqual(data)
    expect(parseGenuiResult(JSON.stringify({ ok: false }), timelineSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { title: 't', stages: many(2) } }), timelineSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { ...data, current: 9 } }), timelineSchema)).toBeNull()
  })
})

describe('show_timeline', () => {
  const KB = 'Requests are submitted, then reviewed within 2 business days, then approved.'
  type Exec = (input: unknown) => Promise<unknown>
  const run = (input: unknown, kb = KB) =>
    (buildGenuiTools(kb) as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.timeline].execute(input)

  it('draws a timeline whose text is plain and whose figures are in the knowledge base', async () => {
    expect(await run(data)).toEqual({ ok: true, data })
    expect(await run({ ...data, current: 2 })).toEqual({ ok: true, data: { ...data, current: 2 } })
  })

  it('refuses a stage with a duration or date the knowledge base does not state', async () => {
    const guessed = [stages[0], { label: 'In review', detail: 'A reviewer checks it within 5 business days.' }, stages[2]]
    expect(await run({ ...data, stages: guessed })).toEqual({ ok: false })
    const dated = [stages[0], stages[1], { label: 'Approved by March 14', detail: 'The change goes live.' }]
    expect(await run({ ...data, stages: dated })).toEqual({ ok: false })
  })

  it('refuses a stage with a link or an email address, since stages are plain text', async () => {
    const linked = [stages[0], stages[1], { label: 'Approved', detail: 'See https://acme.test/status' }]
    expect(await run({ ...data, stages: linked })).toEqual({ ok: false })
    const emailed = [stages[0], stages[1], { label: 'Approved', detail: 'Write to help@acme.test' }]
    expect(await run({ ...data, stages: emailed })).toEqual({ ok: false })
  })

  it('tells the assistant when to use it, how it differs from steps, and when to mark a current stage', () => {
    const description = (buildGenuiTools(KB) as unknown as Record<string, { description: string }>)[GENUI_TOOL_NAMES.timeline].description
    expect(description).toMatch(/how a process works, review stages, trial or onboarding phases/)
    expect(description).toMatch(/Use show_steps instead for actions the visitor takes/)
    expect(description).toMatch(/Never add a date or duration the knowledge base does not state/)
    expect(description).toMatch(/Set current .* only when the knowledge base or the visitor's own message makes clear/)
    expect(description).toMatch(/no links/)
  })

  it('is described in the assistant guidance, apart from steps', () => {
    const text = buildWidgetInstructions({ orgName: 'Acme', answerScope: 'general', contextBlock: '', guidance: null })
    expect(text).toContain(
      "show_timeline for stages that happen over time, such as how a process works or the phases of a trial (steps are actions the visitor takes in order; a timeline is stages that happen to them, and marks a current stage only when the knowledge base or the visitor's message makes it clear)"
    )
  })
})

describe('TimelineCard', () => {
  const items = () => within(screen.getByRole('region', { name: data.title })).getAllByRole('listitem')

  it('shows every stage in order with its description, and marks none as current when no current stage is given', () => {
    render(<TimelineCard data={data} />)
    const li = items()
    expect(li.map((l) => l.textContent)).toEqual([
      'SubmittedYour request reaches the review queue.',
      'In reviewA reviewer checks it within 2 business days.',
      'ApprovedYou get an email and the change goes live.',
    ])
    for (const l of li) expect(l.getAttribute('aria-current')).toBeNull()
    expect(screen.queryByText('Now')).toBeNull()
    expect(screen.queryByText('(done)')).toBeNull()
  })

  it('marks the current stage with aria-current, a visible "Now" and the brand color; earlier stages are done and later ones quieter', () => {
    render(<TimelineCard data={{ ...data, current: 2 }} />)
    const [first, second, third] = items()
    expect(second.getAttribute('aria-current')).toBe('step')
    expect(first.getAttribute('aria-current')).toBeNull()
    expect(third.getAttribute('aria-current')).toBeNull()

    // Not by color alone: a "Now" badge in text, beside the label.
    const now = within(second).getByText('Now')
    expect(now.className).toContain('text-brand-link')
    expect(within(second).getByText('In review').className).toContain('font-semibold')

    // The earlier stage says it is done to screen readers and shows a check.
    expect(within(first).getByText('(done)').className).toContain('sr-only')
    expect(first.querySelector('svg')).not.toBeNull()
    expect(within(third).queryByText('(done)')).toBeNull()

    // The later stage is quieter: a gray label and a hollow gray marker.
    expect(within(third).getByText('Approved').className).toContain('text-gray-500')
    expect(third.querySelector('[aria-hidden="true"] > span')!.className).toContain('border-gray-300')
    expect(second.querySelector('[aria-hidden="true"] > span')!.className).toContain('bg-brand-600')
  })

  it('treats the first stage as current with nothing done before it, and the last stage with everything done', () => {
    const { unmount } = render(<TimelineCard data={{ ...data, current: 1 }} />)
    expect(items()[0].getAttribute('aria-current')).toBe('step')
    expect(screen.queryAllByText('(done)')).toHaveLength(0)
    unmount()
    render(<TimelineCard data={{ ...data, current: 3 }} />)
    expect(items()[2].getAttribute('aria-current')).toBe('step')
    expect(screen.queryAllByText('(done)')).toHaveLength(2)
  })

  it('is always one vertical list, with a line joining each stage to the next', () => {
    const { container } = render(<TimelineCard data={{ title: 't', stages: many(4) }} />)
    const list = container.querySelector('ol')!
    expect(list.className).not.toMatch(/flex-row|grid-cols|sm:|md:|pointer-fine:/)
    const lines = container.querySelectorAll('li [aria-hidden="true"] > span:nth-child(2)')
    expect(lines).toHaveLength(3)
  })

  it('wraps a long label or description instead of cutting it off', () => {
    const long = 'A'.repeat(60)
    render(<TimelineCard data={{ title: 't', stages: [{ label: long, detail: 'B'.repeat(160) }, ...many(2)] }} />)
    for (const text of [long, 'B'.repeat(160)]) {
      const el = screen.getByText(text)
      expect(el.className).toContain('break-words')
      expect(el.className).not.toMatch(/truncate|line-clamp|whitespace-nowrap/)
    }
  })
})
