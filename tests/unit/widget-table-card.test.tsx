// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { TableCard } from '@/app/widget/[widgetToken]/genui-cards'
import {
  GENUI_TOOL_NAMES,
  TABLE_CELL_MAX_CHARS,
  TABLE_HEADING_MAX_CHARS,
  TABLE_MAX_ROWS,
  parseGenuiResult,
  tableSchema,
} from '@/lib/widget/genui'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { buildWidgetInstructions } from '@/lib/widget/instructions'

/**
 * The table card: its shape (two to four columns, one to ten rows, exactly one
 * cell per column in every row), the server tool (plain text, every figure from
 * the knowledge base), the card (each row a box headed by its first cell, every
 * other cell under its column's name), and the assistant guidance that keeps
 * Markdown tables out of replies.
 */

const data = {
  title: 'Integrations',
  columns: ['Category', 'Integrations', 'What they are for'],
  rows: [
    ['Chat and community', 'Discord, Slack, Telegram', 'Answer in servers, channels and groups'],
    ['Forums', 'Discourse', 'Reply to forum topics'],
    ['Website and email', 'Website widget, Email', 'Embed chat or turn email into tickets'],
  ],
}
const rows = (n: number, width = 2) => Array.from({ length: n }, (_, i) => Array.from({ length: width }, (_, j) => `Cell ${i + 1}.${j + 1}`))

describe('tableSchema', () => {
  it('accepts two to four columns and one to ten rows', () => {
    expect(tableSchema.safeParse(data).success).toBe(true)
    expect(tableSchema.safeParse({ columns: ['A', 'B'], rows: rows(1) }).success).toBe(true)
    expect(tableSchema.safeParse({ columns: ['A', 'B', 'C', 'D'], rows: rows(TABLE_MAX_ROWS, 4) }).success).toBe(true)
  })

  it('refuses too few or too many columns or rows', () => {
    expect(tableSchema.safeParse({ columns: ['A'], rows: [['x']] }).success).toBe(false)
    expect(tableSchema.safeParse({ columns: ['A', 'B', 'C', 'D', 'E'], rows: rows(1, 5) }).success).toBe(false)
    expect(tableSchema.safeParse({ columns: ['A', 'B'], rows: [] }).success).toBe(false)
    expect(tableSchema.safeParse({ columns: ['A', 'B'], rows: rows(TABLE_MAX_ROWS + 1) }).success).toBe(false)
  })

  it('refuses a row whose cell count does not match the columns', () => {
    expect(tableSchema.safeParse({ columns: ['A', 'B', 'C'], rows: [['1', '2', '3'], ['1', '2']] }).success).toBe(false)
    expect(tableSchema.safeParse({ columns: ['A', 'B'], rows: [['1', '2', '3']] }).success).toBe(false)
  })

  it('refuses blank or over-long headings, cells and titles', () => {
    expect(tableSchema.safeParse({ columns: ['A', ' '], rows: rows(1) }).success).toBe(false)
    expect(tableSchema.safeParse({ columns: ['A', 'B'], rows: [['x', '  ']] }).success).toBe(false)
    expect(tableSchema.safeParse({ columns: ['A', 'b'.repeat(TABLE_HEADING_MAX_CHARS + 1)], rows: rows(1) }).success).toBe(false)
    expect(tableSchema.safeParse({ columns: ['A', 'B'], rows: [['x', 'y'.repeat(TABLE_CELL_MAX_CHARS + 1)]] }).success).toBe(false)
    expect(tableSchema.safeParse({ title: ' ', columns: ['A', 'B'], rows: rows(1) }).success).toBe(false)
  })

  it('reads back only a result the server let through', () => {
    expect(parseGenuiResult(JSON.stringify({ ok: true, data }), tableSchema)).toEqual(data)
    expect(parseGenuiResult(JSON.stringify({ ok: false }), tableSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { columns: ['A'], rows: [['x']] } }), tableSchema)).toBeNull()
  })
})

describe('show_table', () => {
  const KB = 'Starter allows 3 seats and 1,000 answers a month. Pro allows 10 seats and 5,000 answers a month.'
  type Exec = (input: unknown) => Promise<unknown>
  const run = (input: unknown, kb = KB) =>
    (buildGenuiTools(kb) as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.table].execute(input)
  const limits = { title: 'Limits by plan', columns: ['Plan', 'Seats', 'Answers'], rows: [['Starter', '3 seats', '1,000 a month'], ['Pro', '10 seats', '5,000 a month']] }

  it('draws a table whose figures are all in the knowledge base, and one with no figures', async () => {
    expect(await run(limits)).toEqual({ ok: true, data: limits })
    expect(await run(data)).toEqual({ ok: true, data })
  })

  it('refuses the card when any figure is not in the knowledge base, in a cell, a heading or the title', async () => {
    expect(await run({ ...limits, rows: [['Starter', '4 seats', '1,000 a month'], limits.rows[1]] })).toEqual({ ok: false })
    expect(await run({ ...limits, columns: ['Plan', 'Seats', 'Answers in 30 days'] })).toEqual({ ok: false })
    expect(await run({ ...limits, title: 'Our 2 plans' })).toEqual({ ok: false })
  })

  it('refuses a table with a link or an email address in it', async () => {
    expect(await run({ ...data, rows: [['Docs', 'See https://acme.test/docs', 'Read more']] })).toEqual({ ok: false })
    expect(await run({ ...data, rows: [['Sales', 'sales@acme.test', 'Write to us']] })).toEqual({ ok: false })
    expect(await run({ ...data, rows: [['Site', 'www.acme.test', 'Visit']] })).toEqual({ ok: false })
  })

  it('tells the assistant when to use it, and never to write a Markdown table', () => {
    const description = (buildGenuiTools(KB) as unknown as Record<string, { description: string }>)[GENUI_TOOL_NAMES.table].description
    expect(description).toMatch(/list of items that each have the same two to four short attributes/)
    expect(description).toMatch(/Use show_comparison instead when the visitor is weighing two to four options/)
    expect(description).toMatch(/Never write a table in Markdown/)
    expect(description).toMatch(/no links/)
    expect(description).toMatch(/at most one component per reply/)
  })

  it('is described in the assistant guidance, with the rule against Markdown tables and diagram code', () => {
    const text = buildWidgetInstructions({ orgName: 'Acme', answerScope: 'general', contextBlock: '', guidance: null })
    expect(text).toContain('show_table for a list of items that share the same two to four short attributes')
    expect(text).toContain('Never write a table in Markdown or diagram code such as Mermaid in your reply')
  })
})

describe('TableCard', () => {
  it('names the card by its title and shows each row as a box headed by its first cell', () => {
    render(<TableCard data={data} />)
    const card = screen.getByRole('region', { name: 'Integrations' })
    const headings = within(card).getAllByRole('heading', { level: 4 })
    expect(headings.map((h) => h.textContent)).toEqual([
      'Category: Chat and community',
      'Category: Forums',
      'Category: Website and email',
    ])
  })

  it('puts the first column name before each row heading for screen readers only', () => {
    render(<TableCard data={data} />)
    const first = screen.getAllByRole('heading', { level: 4 })[0]
    const hidden = first.querySelector('.sr-only')!
    expect(hidden.textContent).toBe('Category: ')
  })

  it('shows every other cell under its column name, in order', () => {
    render(<TableCard data={data} />)
    const row = screen.getAllByRole('heading', { level: 4 })[1].closest('li')!
    const terms = [...row.querySelectorAll('dt')].map((dt) => dt.textContent)
    const values = [...row.querySelectorAll('dd')].map((dd) => dd.textContent)
    expect(terms).toEqual(['Integrations', 'What they are for'])
    expect(values).toEqual(['Discourse', 'Reply to forum topics'])
  })

  it('has a fallback name and no title heading when there is no title', () => {
    render(<TableCard data={{ columns: ['A', 'B'], rows: [['one', 'two']] }} />)
    const card = screen.getByRole('region', { name: 'Table' })
    expect(within(card).queryByRole('heading', { level: 3 })).toBeNull()
  })

  it('wraps long words and draws text, never links', () => {
    const long = 'x'.repeat(TABLE_CELL_MAX_CHARS)
    const { container } = render(<TableCard data={{ columns: ['A', 'B'], rows: [['https://acme.test', long]] }} />)
    expect(container.querySelector('a')).toBeNull()
    expect(screen.getByText(long).className).toContain('break-words')
  })
})
