// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { ComparisonCard } from '@/app/widget/[widgetToken]/genui-cards'
import { GENUI_TOOL_NAMES, comparisonSchema, parseGenuiResult } from '@/lib/widget/genui'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { buildWidgetInstructions } from '@/lib/widget/instructions'

/**
 * The comparison card (#656): its shape (2 to 4 options, each a title, an
 * optional headline value and 1 to 6 points, and an optional highlighted
 * option that must be one of them), the server tool (plain text, every figure
 * from the knowledge base), the card (the highlighted option marked in text
 * and color, none marked when none is chosen, stacked on touch screens and
 * side by side with a mouse), and the assistant guidance.
 */

const options = [
  { title: 'Starter', value: '$29/mo', points: ['1 workspace', 'Email support'] },
  { title: 'Pro', value: '$79/mo', points: ['5 workspaces', 'Priority support', 'Audit log'] },
  { title: 'Enterprise', points: ['Unlimited workspaces', 'A named contact'] },
]
const data = { title: 'Our plans', options }
const many = (n: number) => Array.from({ length: n }, (_, i) => ({ title: `Option ${i + 1}`, points: ['A point'] }))

describe('comparisonSchema', () => {
  it('takes 2 to 4 options, with or without a title, value or highlighted option', () => {
    expect(comparisonSchema.safeParse(data).success).toBe(true)
    expect(comparisonSchema.safeParse({ options: many(2) }).success).toBe(true)
    expect(comparisonSchema.safeParse({ options: many(4), highlighted: 4, highlightLabel: 'Best value' }).success).toBe(true)
  })

  it('refuses a single option, more than 4, an option with no points or more than 6, or a blank title', () => {
    expect(comparisonSchema.safeParse({ options: many(1) }).success).toBe(false)
    expect(comparisonSchema.safeParse({ options: many(5) }).success).toBe(false)
    expect(comparisonSchema.safeParse({ options: [{ title: 'A', points: [] }, ...many(1)] }).success).toBe(false)
    expect(comparisonSchema.safeParse({ options: [{ title: 'A', points: Array(7).fill('p') }, ...many(1)] }).success).toBe(false)
    expect(comparisonSchema.safeParse({ options: [{ title: ' ', points: ['p'] }, ...many(1)] }).success).toBe(false)
    expect(comparisonSchema.safeParse({ options: [{ title: 'A', points: ['p'], value: 'x'.repeat(25) }, ...many(1)] }).success).toBe(false)
  })

  it('refuses a highlighted option that is not one of the options', () => {
    expect(comparisonSchema.safeParse({ ...data, highlighted: 0 }).success).toBe(false)
    expect(comparisonSchema.safeParse({ ...data, highlighted: 4 }).success).toBe(false)
    expect(comparisonSchema.safeParse({ ...data, highlighted: 3 }).success).toBe(true)
  })

  it('draws nothing from a result that is refused or the wrong shape', () => {
    expect(parseGenuiResult(JSON.stringify({ ok: true, data }), comparisonSchema)).toEqual(data)
    expect(parseGenuiResult(JSON.stringify({ ok: false }), comparisonSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { options: many(1) } }), comparisonSchema)).toBeNull()
  })
})

describe('show_comparison', () => {
  const KB = 'Starter is $29/mo with 1 workspace and email support. Pro is $79/mo with 5 workspaces, priority support and an audit log. Enterprise has unlimited workspaces and a named contact.'
  type Exec = (input: unknown) => Promise<unknown>
  const run = (input: unknown, kb = KB) =>
    (buildGenuiTools(kb) as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.comparison].execute(input)

  it('draws a comparison whose figures are all in the knowledge base', async () => {
    expect(await run(data)).toEqual({ ok: true, data })
    expect(await run({ ...data, highlighted: 2 })).toMatchObject({ ok: true })
  })

  it('refuses the card when any figure is not in the knowledge base, in a value, a point, a title or the label', async () => {
    const swap = (i: number, patch: object) => options.map((o, j) => (j === i ? { ...o, ...patch } : o))
    expect(await run({ ...data, options: swap(1, { value: '$99/mo' }) })).toEqual({ ok: false })
    expect(await run({ ...data, options: swap(1, { points: ['10 workspaces'] }) })).toEqual({ ok: false })
    expect(await run({ ...data, options: swap(0, { title: 'Starter 2' }) })).toEqual({ ok: false })
    expect(await run({ ...data, title: 'Our 3 best plans' })).toEqual({ ok: false })
    expect(await run({ ...data, highlighted: 2, highlightLabel: 'Save 20%' })).toEqual({ ok: false })
  })

  it('refuses an option with a link or an email address, since links stay in the link card', async () => {
    const linked = options.map((o, i) => (i === 2 ? { ...o, points: ['See https://acme.test/enterprise'] } : o))
    expect(await run({ ...data, options: linked })).toEqual({ ok: false })
    const emailed = options.map((o, i) => (i === 2 ? { ...o, points: ['Email sales@acme.test'] } : o))
    expect(await run({ ...data, options: emailed })).toEqual({ ok: false })
  })

  it('tells the assistant when to use it, never for one option, and when to highlight', () => {
    const description = (buildGenuiTools(KB) as unknown as Record<string, { description: string }>)[GENUI_TOOL_NAMES.comparison].description
    expect(description).toMatch(/weighing two to four options \(plans, versions or setups\) and the knowledge base context describes each/)
    expect(description).toMatch(/Do not use it for a single option, or when the knowledge base does not cover every option/)
    expect(description).toMatch(/Set highlighted .* only when the knowledge base recommends one option/)
    expect(description).toMatch(/no links/)
    expect(description).toMatch(/at most one component per reply/)
  })

  it('is described in the assistant guidance beside the other cards', () => {
    const text = buildWidgetInstructions({ orgName: 'Acme', answerScope: 'general', contextBlock: '', guidance: null })
    expect(text).toContain(
      'show_comparison when the visitor is weighing two to four options that the knowledge base describes, such as plans or versions (never for a single option)'
    )
  })
})

describe('ComparisonCard', () => {
  const columns = () => within(screen.getByRole('region', { name: 'Our plans' })).getAllByRole('heading', { level: 4 }).map((h) => h.closest('li')!)

  it('shows each option with its title, value and points, and marks none when none is highlighted', () => {
    render(<ComparisonCard data={data} />)
    const [starter, pro, enterprise] = columns()
    expect(within(starter).getByRole('heading').textContent).toBe('Starter')
    expect(within(starter).getByText('$29/mo').className).toContain('text-brand-link')
    expect(within(pro).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['5 workspaces', 'Priority support', 'Audit log'])
    expect(within(enterprise).queryByText(/\$/)).toBeNull()
    expect(screen.queryByText('Recommended')).toBeNull()
    for (const col of columns()) {
      expect(col.dataset.highlighted).toBeUndefined()
      expect(col.className).not.toContain('border-brand-600')
    }
  })

  it('marks the highlighted option with a brand border and a text label read before its title', () => {
    render(<ComparisonCard data={{ ...data, highlighted: 2 }} />)
    const [starter, pro] = columns()
    expect(pro.className).toContain('border-brand-600')
    expect(starter.className).not.toContain('border-brand-600')
    const label = within(pro).getByText('Recommended')
    expect(label.compareDocumentPosition(within(pro).getByRole('heading')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(starter).queryByText('Recommended')).toBeNull()
  })

  it('uses the label the card names for the highlighted option', () => {
    render(<ComparisonCard data={{ ...data, highlighted: 1, highlightLabel: 'Most popular' }} />)
    const label = within(columns()[0]).getByText('Most popular')
    // A long one-word label wraps inside a narrow option instead of sticking out.
    expect(label.className).toContain('max-w-full')
    expect(label.className).toContain('break-words')
    expect(screen.queryByText('Recommended')).toBeNull()
  })

  it('stacks the options on a touch screen and sets them side by side with a mouse: up to three in a row, four as two by two', () => {
    const layout = (n: number) => {
      const { container, unmount } = render(<ComparisonCard data={{ options: many(n) }} />)
      const list = container.querySelector('section > ul')!.className
      const option = container.querySelector('section > ul > li')!.className
      unmount()
      return { list, option }
    }
    for (const n of [2, 3, 4]) {
      const { list, option } = layout(n)
      expect(list).toMatch(/(^| )flex-col( |$)/)
      expect(list).toContain('pointer-fine:flex-row')
      expect(list).toContain('pointer-fine:flex-wrap')
      expect(option).toContain('pointer-fine:grow')
      expect(option).toContain('min-w-0')
    }
    expect(layout(2).option).toContain('pointer-fine:basis-28')
    expect(layout(3).option).toContain('pointer-fine:basis-28')
    expect(layout(4).option).toContain('pointer-fine:basis-[calc(50%-0.25rem)]')
  })

  it('names the card even without a title', () => {
    render(<ComparisonCard data={{ options: many(2) }} />)
    expect(screen.getByRole('region', { name: 'Comparison' })).toBeTruthy()
  })

  it('wraps long titles, values and points instead of cutting them off', () => {
    const long = { title: 'T'.repeat(40), value: 'V'.repeat(24), points: ['P'.repeat(80)] }
    render(<ComparisonCard data={{ options: [long, ...many(1)] }} />)
    for (const text of [long.title, long.value, long.points[0]]) {
      const el = screen.getByText(text)
      expect(el.className).toContain('break-words')
      expect(el.className).not.toMatch(/truncate|line-clamp|whitespace-nowrap/)
    }
  })
})
