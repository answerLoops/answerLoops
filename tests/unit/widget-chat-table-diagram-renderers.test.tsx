// @vitest-environment happy-dom
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'

/**
 * The show_table and show_diagram renderers WidgetChat registers with
 * CopilotKit. The headless hooks are faked so each registered renderer's
 * `render` function is captured, then driven with the states the runtime
 * passes: a pending call, a complete result the server let through, a refused
 * result, a result that fails the card's schema, and a result that is not
 * JSON. The cards themselves are covered in widget-table-card and
 * widget-diagram-card; these tests cover only the wiring from tool result to
 * card.
 */

vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))

vi.mock('mermaid', () => ({
  default: { initialize: vi.fn(), render: vi.fn(async () => ({ svg: '<svg></svg>' })) },
}))

type RenderArgs = { status: string; result?: unknown; args?: unknown; name?: string }
type RenderFn = (props: RenderArgs) => ReactNode

const h = vi.hoisted(() => ({
  renderers: new Map<string, (props: { status: string; result?: unknown }) => unknown>(),
}))

vi.mock('@copilotkit/react-core/v2', () => ({
  CopilotKitProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@copilotkit/react-core/v2/headless', () => ({
  useAgent: () => ({
    agent: {
      messages: [],
      addMessage: () => {},
      runAgent: async () => {},
      subscribe: () => ({ unsubscribe: () => {} }),
    },
    isReady: true,
  }),
  useRenderTool: (cfg: { name: string; render: (props: { status: string; result?: unknown }) => unknown }) => {
    h.renderers.set(cfg.name, cfg.render)
  },
  useRenderToolCall: () => () => null,
}))

function renderer(name: string): RenderFn {
  const fn = h.renderers.get(name)
  if (!fn) throw new Error(`no renderer registered for ${name}`)
  return fn as RenderFn
}

/** Mounts whatever a renderer returns, so the test sees what the visitor would. */
function mount(name: string, props: RenderArgs) {
  return render(<>{renderer(name)(props)}</>)
}

beforeAll(async () => {
  const { WidgetChat } = await import('@/app/widget/[widgetToken]/widget-chat')
  const { unmount } = render(
    <WidgetChat widgetToken={'a'.repeat(48)} renderToken="test-render-token" orgName="Acme" showBranding isSelfPreview={false} leadCaptureMode="up-front" />
  )
  unmount()
})

const tableData = {
  title: 'Plans by limit',
  columns: ['Plan', 'Seats', 'Price'],
  rows: [
    ['Starter', '3', '$49'],
    ['Growth', '10', '$149'],
  ],
}

const diagramData = {
  title: 'How a question is answered',
  nodes: [
    { id: 'ask', label: 'Visitor asks' },
    { id: 'search', label: 'Search articles' },
    { id: 'reply', label: 'Reply' },
  ],
  edges: [
    { from: 'ask', to: 'search' },
    { from: 'search', to: 'reply', label: 'finds articles' },
  ],
}

const ok = (data: unknown) => JSON.stringify({ ok: true, data })

describe('WidgetChat: show_table renderer', () => {
  it('shows a hidden placeholder while the call is still running', () => {
    const { container } = mount('show_table', { status: 'executing' })
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy()
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('also shows the placeholder while the arguments are still streaming in', () => {
    const { container } = mount('show_table', { status: 'inProgress' })
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy()
  })

  it('draws the table card from a result the server let through', () => {
    mount('show_table', { status: 'complete', result: ok(tableData) })
    const card = screen.getByRole('region', { name: 'Plans by limit' })
    expect(card).toBeTruthy()
    const headings = screen.getAllByRole('heading', { level: 4 }).map((el) => el.textContent)
    expect(headings).toEqual(['Plan: Starter', 'Plan: Growth'])
  })

  it('draws nothing when the server refused the card', () => {
    const { container } = mount('show_table', { status: 'complete', result: JSON.stringify({ ok: false }) })
    expect(container.innerHTML).toBe('')
  })

  it('draws nothing when a row has a different number of cells than the columns', () => {
    const bad = { ...tableData, rows: [['Starter', '3']] }
    const { container } = mount('show_table', { status: 'complete', result: ok(bad) })
    expect(container.innerHTML).toBe('')
  })

  it('draws nothing when the result is not JSON', () => {
    const { container } = mount('show_table', { status: 'complete', result: 'not json at all' })
    expect(container.innerHTML).toBe('')
  })

  it('draws nothing when the call finished with no result', () => {
    const { container } = mount('show_table', { status: 'complete', result: undefined })
    expect(container.innerHTML).toBe('')
  })
})

describe('WidgetChat: show_diagram renderer', () => {
  it('shows a hidden placeholder while the call is still running', () => {
    const { container } = mount('show_diagram', { status: 'executing' })
    expect(container.querySelector('[aria-hidden="true"]')).toBeTruthy()
    expect(screen.queryByTestId('diagram-card')).toBeNull()
  })

  it('draws the diagram card from a result the server let through', async () => {
    mount('show_diagram', { status: 'complete', result: ok(diagramData) })
    const card = screen.getByTestId('diagram-card')
    expect(card.getAttribute('aria-label')).toBe('How a question is answered')
    await waitFor(() => expect(screen.getByTestId('diagram-drawing')).toBeTruthy())
  })

  it('draws nothing when the server refused the card', () => {
    const { container } = mount('show_diagram', { status: 'complete', result: JSON.stringify({ ok: false }) })
    expect(container.innerHTML).toBe('')
  })

  it('draws nothing when an arrow points at a box that does not exist', () => {
    const bad = { ...diagramData, edges: [...diagramData.edges, { from: 'reply', to: 'missing' }] }
    const { container } = mount('show_diagram', { status: 'complete', result: ok(bad) })
    expect(container.innerHTML).toBe('')
  })

  it('draws nothing when the result is not JSON', () => {
    const { container } = mount('show_diagram', { status: 'complete', result: '<svg>raw</svg>' })
    expect(container.innerHTML).toBe('')
  })
})
