// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import type { Message } from '@ag-ui/client'

/**
 * The chat on a phone (#344). public/widget.js, run against a stub DOM, shows
 * the open chat full screen below 480px, keeps its own close button over the
 * chat so the visitor can always get out from the host page, and tells the chat
 * page whether it is full screen. The chat page, given that message by its
 * parent frame only, keeps the header's top-right corner clear for that button.
 */

const SOURCE = fs.readFileSync(path.join(process.cwd(), 'public/widget.js'), 'utf8')
const LOADER_TOKEN = 'a1'.repeat(24)

interface El {
  tag: string
  id: string
  textContent: string
  title: string
  attrs: Record<string, string>
  children: El[]
  listeners: Record<string, (arg?: unknown) => void>
  classes: Set<string>
  src: string
  contentWindow: { postMessage(data: unknown, origin: string): void }
  posted: Array<{ data: unknown; origin: string }>
  setAttribute(k: string, v: string): void
  getAttribute(k: string): string | null
  removeAttribute(k: string): void
  addEventListener(type: string, fn: (arg?: unknown) => void): void
  appendChild(c: El): void
  focus(): void
  classList: { add(c: string): void; remove(c: string): void }
}

function el(tag: string): El {
  const e: El = {
    tag,
    id: '',
    textContent: '',
    title: '',
    attrs: {},
    children: [],
    listeners: {},
    classes: new Set(),
    src: '',
    posted: [],
    contentWindow: { postMessage: (data, origin) => void e.posted.push({ data, origin }) },
    setAttribute(k, v) {
      e.attrs[k] = v
    },
    getAttribute(k) {
      return k in e.attrs ? e.attrs[k] : null
    },
    removeAttribute(k) {
      delete e.attrs[k]
    },
    addEventListener(type, fn) {
      e.listeners[type] = fn
    },
    appendChild(c) {
      e.children.push(c)
    },
    focus() {},
    classList: {
      add: (c) => void e.classes.add(c),
      remove: (c) => void e.classes.delete(c),
    },
  }
  return e
}

/** A matchMedia whose answer the test can flip, firing its change listeners. */
function fakeMedia(initial: boolean) {
  const listeners: Array<() => void> = []
  const query = {
    matches: initial,
    addEventListener: (_type: string, fn: () => void) => void listeners.push(fn),
  }
  return {
    matchMedia: vi.fn(() => query),
    set(next: boolean) {
      query.matches = next
      listeners.forEach((fn) => fn())
    },
  }
}

async function loader({ baseUrl = 'https://app.test', media }: { baseUrl?: string; media?: ReturnType<typeof fakeMedia> } = {}) {
  const script = el('script')
  script.attrs['data-base-url'] = baseUrl
  script.attrs['data-widget-id'] = LOADER_TOKEN
  const head = el('head')
  const body = el('body')
  const windowListeners: Record<string, (event: unknown) => void> = {}
  const sandbox: Record<string, unknown> = {
    document: {
      currentScript: script,
      readyState: 'complete',
      head,
      body,
      createElement: (tag: string) => el(tag),
      createElementNS: (_ns: string, tag: string) => el(tag),
      getElementsByTagName: () => [script],
      addEventListener: () => {},
    },
    location: { origin: 'https://customer.test' },
    setTimeout,
    clearTimeout,
    Promise,
    AbortController,
    URL,
    encodeURI,
    decodeURI,
    encodeURIComponent,
    Object,
    Date,
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      windowListeners[type] = fn
    },
    fetch: async () => ({ ok: true, json: async () => ({ token: LOADER_TOKEN, display: {} }) }),
  }
  if (media) sandbox.matchMedia = media.matchMedia
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox)
  await new Promise((r) => setTimeout(r, 20))
  const panel = () => body.children.find((c) => c.id === 'cp-widget-panel')!
  const bubble = () => body.children.find((c) => c.id === 'cp-widget-bubble')!
  const frame = () => panel().children.find((c) => c.tag === 'iframe')!
  return {
    css: head.children.map((c) => c.textContent).join(''),
    panel,
    bubble,
    frame,
    open() {
      bubble().listeners.click()
      frame().listeners.load()
    },
    message: (event: { origin: string; source: unknown; data: unknown }) => windowListeners.message(event),
  }
}

const layoutMessages = (frame: El) =>
  frame.posted.filter((p) => (p.data as { type?: string }).type === 'answerloops:panel-layout')

describe('public/widget.js on a phone', () => {
  it('fills the screen below 480px, sized to the visible viewport', async () => {
    const w = await loader()
    const phone = w.css.slice(w.css.indexOf('@media (max-width: 480px)'))
    expect(phone).toContain('#cp-widget-panel{top:0;right:0;bottom:0;left:0;width:100%')
    expect(phone).toContain('height:100dvh')
    expect(phone).toContain('border-radius:0')
  })

  it('keeps the close button on the host page, over the open chat', async () => {
    const w = await loader()
    // The bubble stacks above the panel at every size, so it is never covered.
    const zIndex = (id: string) => Number(new RegExp(`#${id}\\{[^}]*z-index:(\\d+)`).exec(w.css)?.[1])
    expect(zIndex('cp-widget-bubble')).toBeGreaterThan(zIndex('cp-widget-panel'))
    // On a phone, the open bubble moves to the top corner rather than being hidden.
    const phone = w.css.slice(w.css.indexOf('@media (max-width: 480px)'))
    expect(phone).toContain('#cp-widget-bubble[aria-expanded="true"]{top:8px;right:8px;bottom:auto')
    expect(phone).not.toMatch(/#cp-widget-bubble[^{]*\{[^}]*display:none/)

    w.open()
    expect(w.bubble().attrs['aria-expanded']).toBe('true')
    expect(w.bubble().attrs['aria-label']).toBe('Close support chat')
  })

  it('closes from the host-page button even when the chat frame never loaded', async () => {
    const w = await loader()
    w.bubble().listeners.click() // opened; the frame's load event never comes
    expect(w.panel().classes.has('cp-open')).toBe(true)
    w.bubble().listeners.click()
    expect(w.panel().classes.has('cp-open')).toBe(false)
    expect(w.bubble().attrs['aria-expanded']).toBe('false')
  })

  it('tells the chat it is full screen, addressed to the chat origin only', async () => {
    const media = fakeMedia(true)
    const w = await loader({ media })
    w.open()
    expect(media.matchMedia).toHaveBeenCalledWith('(max-width: 480px)')
    expect(layoutMessages(w.frame())).toEqual([
      { data: { type: 'answerloops:panel-layout', fullScreen: true }, origin: 'https://app.test' },
    ])
  })

  it('tells the chat it is not full screen on a wider browser', async () => {
    const w = await loader({ media: fakeMedia(false) })
    w.open()
    expect(layoutMessages(w.frame()).map((p) => p.data)).toEqual([{ type: 'answerloops:panel-layout', fullScreen: false }])
  })

  it('tells the chat again when the browser crosses the phone width', async () => {
    const media = fakeMedia(false)
    const w = await loader({ media })
    w.open()
    media.set(true)
    media.set(false)
    expect(layoutMessages(w.frame()).map((p) => (p.data as { fullScreen: boolean }).fullScreen)).toEqual([false, true, false])
  })

  it('sends nothing about layout before the chat page has loaded', async () => {
    const media = fakeMedia(false)
    const w = await loader({ media })
    w.bubble().listeners.click()
    media.set(true)
    expect(layoutMessages(w.frame())).toEqual([])
  })

  it('closes on a close message from its own frame, and ignores one from another origin or window', async () => {
    const w = await loader()
    w.open()
    w.message({ origin: 'https://evil.test', source: w.frame().contentWindow, data: { type: 'answerloops:close-panel' } })
    expect(w.panel().classes.has('cp-open')).toBe(true)
    w.message({ origin: 'https://app.test', source: {}, data: { type: 'answerloops:close-panel' } })
    expect(w.panel().classes.has('cp-open')).toBe(true)
    w.message({ origin: 'https://app.test', source: w.frame().contentWindow, data: { type: 'answerloops:close-panel' } })
    expect(w.panel().classes.has('cp-open')).toBe(false)
    expect(w.bubble().attrs['aria-expanded']).toBe('false')
  })

  it('still closes on a close message when the base address has a path', async () => {
    const w = await loader({ baseUrl: 'https://app.test/support/' })
    w.open()
    expect(w.frame().src).toBe(`https://app.test/support/widget/${LOADER_TOKEN}`)
    w.message({ origin: 'https://app.test', source: w.frame().contentWindow, data: { type: 'answerloops:close-panel' } })
    expect(w.panel().classes.has('cp-open')).toBe(false)
  })
})

// ── The chat page ───────────────────────────────────────────────────────────

const h = vi.hoisted(() => ({ messages: [] as Message[] }))

vi.mock('@copilotkit/react-core/v2', () => ({
  CopilotKitProvider: ({ children }: { children: React.ReactNode }) => children,
}))
vi.mock('@copilotkit/react-core/v2/headless', () => ({
  useAgent: () => ({
    agent: {
      messages: h.messages,
      addMessage: vi.fn(),
      setMessages: vi.fn(),
      runAgent: vi.fn(async () => {}),
      subscribe: () => ({ unsubscribe: () => {} }),
    },
    isReady: true,
  }),
  useRenderTool: () => {},
  useRenderToolCall: () => () => null,
}))

const CHAT_TOKEN = 'a'.repeat(48)

async function renderChat() {
  const { WidgetChat } = await import('@/app/widget/[widgetToken]/widget-chat')
  render(<WidgetChat widgetToken={CHAT_TOKEN} renderToken="test-render-token" orgName="Acme" showBranding isSelfPreview={false} leadCaptureMode="off" />)
}

function embedIn(parent: object) {
  Object.defineProperty(window, 'parent', { value: parent, configurable: true })
}

const header = () => screen.getByText('Acme Support').closest('div.shrink-0') as HTMLElement

function layout(source: unknown, data: unknown) {
  act(() => {
    window.dispatchEvent(new MessageEvent('message', { data, source: source as Window }))
  })
}

describe('WidgetChat on a phone', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    Element.prototype.scrollIntoView = vi.fn()
    localStorage.clear()
  })

  afterEach(() => {
    // Put the real parent back so later tests see a page that is not embedded.
    Object.defineProperty(window, 'parent', { value: window, configurable: true })
    vi.unstubAllGlobals()
  })

  it('starts with an ordinary header', async () => {
    embedIn({})
    await renderChat()
    expect(header().dataset.closeCorner).toBeUndefined()
    expect(header().className).toContain('px-4')
  })

  it('keeps the top-right corner clear while the embed says it is full screen, and gives it back after', async () => {
    const host = {}
    embedIn(host)
    await renderChat()
    layout(host, { type: 'answerloops:panel-layout', fullScreen: true })
    expect(header().dataset.closeCorner).toBe('reserved')
    expect(header().className).toContain('pr-[68px]')

    layout(host, { type: 'answerloops:panel-layout', fullScreen: false })
    expect(header().dataset.closeCorner).toBeUndefined()
  })

  it('ignores the layout message from anything but its parent frame', async () => {
    embedIn({})
    await renderChat()
    layout({}, { type: 'answerloops:panel-layout', fullScreen: true })
    expect(header().dataset.closeCorner).toBeUndefined()
  })

  it('ignores a layout message without a yes or no', async () => {
    const host = {}
    embedIn(host)
    await renderChat()
    layout(host, { type: 'answerloops:panel-layout', fullScreen: 'yes' })
    layout(host, { type: 'answerloops:panel-layout' })
    expect(header().dataset.closeCorner).toBeUndefined()
  })

  it('ignores layout messages when opened on its own, outside the widget', async () => {
    await renderChat()
    layout(window, { type: 'answerloops:panel-layout', fullScreen: true })
    expect(header().dataset.closeCorner).toBeUndefined()
  })
})
