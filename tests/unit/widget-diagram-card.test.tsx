// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import {
  DIAGRAM_MAX_ACROSS,
  DIAGRAM_MAX_EDGES,
  DIAGRAM_MAX_NODES,
  DIAGRAM_NODE_LABEL_MAX_CHARS,
  GENUI_TOOL_NAMES,
  diagramSchema,
  diagramToMermaid,
  parseGenuiResult,
  type DiagramData,
} from '@/lib/widget/genui'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { buildWidgetInstructions } from '@/lib/widget/instructions'

/**
 * The diagram card: its shape (boxes and arrows as data, labels that can't
 * break out of the drawing, every arrow joining two real boxes, no loose
 * boxes), the drawing text the widget builds from it (its own ids, every label
 * quoted), the server tool (plain text, every figure from the knowledge base),
 * and the card (Mermaid loaded only when a diagram appears, strict and without
 * HTML labels, a text list of the connections for screen readers, and the same
 * list shown when drawing fails).
 */

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async (_id: string, _source: string) => ({ svg: '<svg data-drawn="yes"><g class="node"></g></svg>' })),
}))
vi.mock('mermaid', () => ({ default: mermaid }))

import { DiagramCard } from '@/app/widget/[widgetToken]/diagram-card'

const data: DiagramData = {
  title: 'How a question is answered',
  nodes: [
    { id: 'ask', label: 'Visitor asks' },
    { id: 'search', label: 'Search articles (published only)' },
    { id: 'answer', label: 'Answer' },
    { id: 'review', label: 'Review queue' },
  ],
  edges: [
    { from: 'ask', to: 'search' },
    { from: 'search', to: 'answer', label: 'found' },
    { from: 'search', to: 'review', label: 'not covered' },
  ],
}
const chain = (n: number) => ({
  title: 'Chain',
  nodes: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, label: `Stage ${i}` })),
  edges: Array.from({ length: n - 1 }, (_, i) => ({ from: `s${i}`, to: `s${i + 1}` })),
})

describe('diagramSchema', () => {
  it('accepts two to twelve boxes joined by arrows', () => {
    expect(diagramSchema.safeParse(data).success).toBe(true)
    expect(diagramSchema.safeParse(chain(2)).success).toBe(true)
    expect(diagramSchema.safeParse(chain(DIAGRAM_MAX_NODES)).success).toBe(true)
    expect(diagramSchema.safeParse({ ...data, direction: 'right' }).success).toBe(true)
  })

  it('refuses too few or too many boxes or arrows', () => {
    expect(diagramSchema.safeParse({ title: 'T', nodes: [{ id: 'a', label: 'A' }], edges: [{ from: 'a', to: 'a' }] }).success).toBe(false)
    expect(diagramSchema.safeParse(chain(DIAGRAM_MAX_NODES + 1)).success).toBe(false)
    expect(diagramSchema.safeParse({ ...data, edges: [] }).success).toBe(false)
    const tooMany = Array.from({ length: DIAGRAM_MAX_EDGES + 1 }, () => ({ from: 'ask', to: 'search' }))
    expect(diagramSchema.safeParse({ ...data, edges: [...data.edges, ...tooMany] }).success).toBe(false)
  })

  it('refuses repeated ids, arrows to boxes that do not exist, arrows from a box to itself, and loose boxes', () => {
    expect(diagramSchema.safeParse({ ...data, nodes: [...data.nodes, { id: 'ask', label: 'Again' }] }).success).toBe(false)
    expect(diagramSchema.safeParse({ ...data, edges: [...data.edges, { from: 'answer', to: 'nowhere' }] }).success).toBe(false)
    expect(diagramSchema.safeParse({ ...data, edges: [...data.edges, { from: 'answer', to: 'answer' }] }).success).toBe(false)
    expect(diagramSchema.safeParse({ ...data, nodes: [...data.nodes, { id: 'alone', label: 'Alone' }] }).success).toBe(false)
  })

  it('refuses ids that are not short letters, digits, - or _', () => {
    const withId = (id: string) => ({ ...data, nodes: [{ id, label: 'X' }, ...data.nodes.slice(1)], edges: [{ from: id, to: 'search' }, ...data.edges.slice(1)] })
    expect(diagramSchema.safeParse(withId('ok_id-1')).success).toBe(true)
    for (const bad of ['has space', 'a;b', 'x'.repeat(25), 'a"b', '']) {
      expect(diagramSchema.safeParse(withId(bad)).success).toBe(false)
    }
  })

  it('refuses labels with characters that could break out of a quoted label or be read as markup', () => {
    const withLabel = (label: string) => ({ ...data, nodes: [{ id: 'ask', label }, ...data.nodes.slice(1)] })
    for (const bad of ['Say "hi"', 'Use `code`', '<b>bold</b>', 'Entity #quot;', 'Back\\slash', 'Two\nlines', 'Tab\there']) {
      expect(diagramSchema.safeParse(withLabel(bad)).success).toBe(false)
    }
    // Ordinary punctuation in words is fine.
    for (const good of ['Sources (GitHub, Notion)', 'Plans: Pro & Team', 'Yes / no?', "Visitor's question", 'Step [optional]', 'a | b; c']) {
      expect(diagramSchema.safeParse(withLabel(good)).success).toBe(true)
    }
    expect(diagramSchema.safeParse(withLabel('x'.repeat(DIAGRAM_NODE_LABEL_MAX_CHARS + 1))).success).toBe(false)
    expect(diagramSchema.safeParse({ ...data, edges: [{ ...data.edges[0], label: 'say "yes"' }, ...data.edges.slice(1)] }).success).toBe(false)
  })

  it('reads back only a result the server let through', () => {
    expect(parseGenuiResult(JSON.stringify({ ok: true, data }), diagramSchema)).toEqual(data)
    expect(parseGenuiResult(JSON.stringify({ ok: false }), diagramSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { ...data, edges: [] } }), diagramSchema)).toBeNull()
  })
})

describe('diagramToMermaid', () => {
  it('builds a top-to-bottom flowchart with its own ids and every label quoted', () => {
    expect(diagramToMermaid(data)).toBe(
      [
        'flowchart TD',
        '  n0["Visitor asks"]',
        '  n1["Search articles (published only)"]',
        '  n2["Answer"]',
        '  n3["Review queue"]',
        '  n0 --> n1',
        '  n1 -->|"found"| n2',
        '  n1 -->|"not covered"| n3',
      ].join('\n')
    )
  })

  it('reads left to right when asked, for a chain of up to four boxes', () => {
    expect(diagramToMermaid({ ...data, direction: 'right' }).split('\n')[0]).toBe('flowchart LR')
    expect(diagramToMermaid({ ...chain(DIAGRAM_MAX_ACROSS), direction: 'right' }).split('\n')[0]).toBe('flowchart LR')
  })

  it('reads top to bottom for a longer chain, so its labels stay readable', () => {
    expect(diagramToMermaid({ ...chain(DIAGRAM_MAX_ACROSS + 1), direction: 'right' }).split('\n')[0]).toBe('flowchart TD')
  })

  it('never uses the model ids in the drawing text', () => {
    const source = diagramToMermaid({ ...data, nodes: data.nodes.map((n) => ({ ...n, id: `click${n.id}` })), edges: data.edges.map((e) => ({ ...e, from: `click${e.from}`, to: `click${e.to}` })) })
    expect(source).not.toContain('click')
  })

  it('blanks out unsafe characters if a payload reaches it without passing the schema', () => {
    const unchecked = { title: 'T', nodes: [{ id: 'a', label: 'x"]\nclick n0 call alert(1)%%{init}%%<img>#quot;`' }, { id: 'b', label: 'B' }], edges: [{ from: 'a', to: 'b', label: '"|' }] } as DiagramData
    const source = diagramToMermaid(unchecked)
    const [, first] = source.split('\n')
    expect(first).toMatch(/^ {2}n0\["[^"`<>#\n]*"\]$/)
    expect(source.split('\n')).toHaveLength(4)
    expect(source).not.toContain('<')
    expect(source).not.toContain('#')
  })
})

describe('show_diagram', () => {
  const KB = 'A visitor question is matched against published articles. Answers cite up to 3 articles. Questions no article covers go to the Review queue.'
  type Exec = (input: unknown) => Promise<unknown>
  const run = (input: unknown, kb = KB) =>
    (buildGenuiTools(kb) as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.diagram].execute(input)

  it('draws a diagram whose figures are all in the knowledge base', async () => {
    expect(await run(data)).toEqual({ ok: true, data })
    const withFigure = { ...data, edges: [...data.edges.slice(0, 2), { from: 'search', to: 'review', label: 'up to 3 articles' }] }
    expect(await run(withFigure)).toMatchObject({ ok: true })
  })

  it('refuses the card when any figure is not in the knowledge base, in a box, an arrow or the title', async () => {
    expect(await run({ ...data, nodes: [{ id: 'ask', label: 'Visitor asks 5 times' }, ...data.nodes.slice(1)] })).toEqual({ ok: false })
    expect(await run({ ...data, edges: [{ ...data.edges[0], label: 'in 2 seconds' }, ...data.edges.slice(1)] })).toEqual({ ok: false })
    expect(await run({ ...data, title: 'The 4 stages' })).toEqual({ ok: false })
  })

  it('refuses a diagram with a link or an email address in it', async () => {
    expect(await run({ ...data, nodes: [{ id: 'ask', label: 'Go to https://acme.test' }, ...data.nodes.slice(1)] })).toEqual({ ok: false })
    expect(await run({ ...data, edges: [{ ...data.edges[0], label: 'help@acme.test' }, ...data.edges.slice(1)] })).toEqual({ ok: false })
  })

  it('tells the assistant when to use it, to give data rather than diagram code, and never to invent parts', () => {
    const description = (buildGenuiTools(KB) as unknown as Record<string, { description: string }>)[GENUI_TOOL_NAMES.diagram].description
    expect(description).toMatch(/visitor asks for a diagram, chart, flowchart or map/)
    expect(description).toMatch(/Every box needs at least one arrow/)
    expect(description).toMatch(/Only show parts and connections the knowledge base states; never invent them/)
    expect(description).toMatch(/Never write diagram code such as Mermaid/)
    expect(description).toMatch(/at most one component per reply/)
  })

  it('is described in the assistant guidance beside the other cards', () => {
    const text = buildWidgetInstructions({ orgName: 'Acme', answerScope: 'general', contextBlock: '', guidance: null })
    expect(text).toContain('show_diagram for a small flowchart of how something works or how its parts connect')
  })
})

describe('DiagramCard', () => {
  beforeEach(() => {
    mermaid.initialize.mockClear()
    mermaid.render.mockClear()
    mermaid.render.mockImplementation(async () => ({ svg: '<svg data-drawn="yes"><g class="node"></g></svg>' }))
  })

  it('shows a placeholder until the drawing is ready, then the drawing', async () => {
    let finish: (v: { svg: string }) => void = () => {}
    mermaid.render.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const { container } = render(<DiagramCard data={data} />)
    const card = screen.getByRole('region', { name: data.title })
    expect(within(card).getByRole('heading', { level: 3 }).textContent).toBe(data.title)
    expect(container.querySelector('.animate-pulse')).not.toBeNull()
    await waitFor(() => expect(mermaid.render).toHaveBeenCalled())
    finish({ svg: '<svg data-drawn="late"></svg>' })
    await waitFor(() => expect(container.querySelector('svg[data-drawn="late"]')).not.toBeNull())
    expect(container.querySelector('.animate-pulse')).toBeNull()
  })

  it('draws the text the widget built, in strict mode with HTML labels off', async () => {
    render(<DiagramCard data={data} />)
    await waitFor(() => expect(mermaid.render).toHaveBeenCalledTimes(1))
    const [id, source] = mermaid.render.mock.calls[0]
    expect(source).toBe(diagramToMermaid(data))
    // useId's colons would break Mermaid's CSS selectors.
    expect(id).toMatch(/^diagram-[A-Za-z0-9_-]+$/)
    const config = mermaid.initialize.mock.calls[0][0]
    expect(config).toMatchObject({ startOnLoad: false, securityLevel: 'strict', htmlLabels: false })
  })

  it('colors the diagram from the chat brand tokens, and falls back to the defaults without them', async () => {
    // happy-dom does not resolve inherited custom properties, so the panel's tokens are stubbed.
    const tokens: Record<string, string> = { '--brand-600': '#2b7a8c', '--brand-50': '#eef7f9' }
    const spy = vi.spyOn(window, 'getComputedStyle').mockReturnValue({ getPropertyValue: (k: string) => tokens[k] ?? '' } as CSSStyleDeclaration)
    const { unmount } = render(<DiagramCard data={data} />)
    await waitFor(() => expect(mermaid.initialize).toHaveBeenCalled())
    spy.mockRestore()
    expect(mermaid.initialize.mock.calls[0][0].themeVariables).toMatchObject({ primaryBorderColor: '#2b7a8c', primaryColor: '#eef7f9', lineColor: '#2b7a8c' })
    unmount()
    mermaid.initialize.mockClear()
    render(<DiagramCard data={data} />)
    await waitFor(() => expect(mermaid.initialize).toHaveBeenCalled())
    expect(mermaid.initialize.mock.calls[0][0].themeVariables).toMatchObject({ primaryBorderColor: '#2563eb', primaryColor: '#eff6ff' })
  })

  it('hides the drawing from screen readers and lists every connection in words instead', async () => {
    const { container } = render(<DiagramCard data={data} />)
    await waitFor(() => expect(container.querySelector('[data-testid="diagram-drawing"] svg')).not.toBeNull())
    expect(container.querySelector('[data-testid="diagram-drawing"]')!.getAttribute('aria-hidden')).toBe('true')
    const list = container.querySelector('ul.sr-only')!
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual([
      'Visitor asks → Search articles (published only)',
      'Search articles (published only) → Answer (found)',
      'Search articles (published only) → Review queue (not covered)',
    ])
  })

  it('shows the connections as a visible list when the drawing fails', async () => {
    mermaid.render.mockRejectedValueOnce(new Error('parse error'))
    const { container } = render(<DiagramCard data={data} />)
    const fallback = await screen.findByTestId('diagram-fallback')
    expect(fallback.className).not.toContain('sr-only')
    expect(within(fallback).getAllByRole('listitem')).toHaveLength(3)
    expect(container.querySelector('svg')).toBeNull()
    expect(container.querySelector('.animate-pulse')).toBeNull()
  })

  it('ignores a drawing that finishes after the card is gone', async () => {
    let finish: (v: { svg: string }) => void = () => {}
    mermaid.render.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)))
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { unmount } = render(<DiagramCard data={data} />)
    await waitFor(() => expect(mermaid.render).toHaveBeenCalled())
    unmount()
    finish({ svg: '<svg></svg>' })
    await new Promise((r) => setTimeout(r, 0))
    expect(errors).not.toHaveBeenCalled()
    errors.mockRestore()
  })
})
