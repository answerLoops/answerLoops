import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

/** What public/widget.js counts, and when. */

const SOURCE = fs.readFileSync(path.join(process.cwd(), 'public/widget.js'), 'utf8')
const TOKEN = 'a1'.repeat(24)

type Listener = (e?: unknown) => void

interface El {
  tag: string
  id: string
  src: string
  title: string
  textContent: string
  className: string
  alt: string
  children: El[]
  listeners: Record<string, Listener>
  attrs: Record<string, string>
  contentWindow: { postMessage: () => void }
  setAttribute(k: string, v: string): void
  getAttribute(k: string): string | null
  removeAttribute(k: string): void
  addEventListener(type: string, fn: Listener): void
  appendChild(c: El): void
  classList: { add: () => void; remove: () => void }
}

function el(tag: string): El {
  const e: El = {
    tag,
    id: '',
    src: '',
    title: '',
    textContent: '',
    className: '',
    alt: '',
    children: [],
    listeners: {},
    attrs: {},
    contentWindow: { postMessage: () => {} },
    setAttribute: (k, v) => void (e.attrs[k] = v),
    getAttribute: (k) => e.attrs[k] ?? null,
    removeAttribute: (k) => void delete e.attrs[k],
    addEventListener: (type, fn) => void (e.listeners[type] = fn),
    appendChild: (c) => void e.children.push(c),
    classList: { add: () => {}, remove: () => {} },
  }
  return e
}

async function load({ countUsage, pathname = '/' }: { countUsage?: boolean; pathname?: string }) {
  const script = el('script')
  script.attrs['data-widget-id'] = TOKEN
  script.src = 'https://app.test/widget.js'
  const body = el('body')
  const counts: { event: string; area: string; widgetId: string }[] = []
  const windowListeners: Record<string, Listener> = {}
  const sandbox: Record<string, unknown> = {
    document: {
      currentScript: script,
      readyState: 'complete',
      head: el('head'),
      body,
      createElement: el,
      createElementNS: (_ns: string, tag: string) => el(tag),
      addEventListener: () => {},
    },
    location: { pathname },
    addEventListener: (type: string, fn: Listener) => void (windowListeners[type] = fn),
    URL,
    setTimeout,
    clearTimeout,
    fetch: async (url: string, init?: { body?: string }) => {
      if (url.endsWith('/api/widget/usage')) counts.push(JSON.parse(init!.body!))
      return { ok: true, json: async () => ({ token: TOKEN, display: {}, countUsage }) }
    },
  }
  sandbox.window = sandbox
  vm.createContext(sandbox)
  vm.runInContext(SOURCE, sandbox)
  await new Promise((r) => setTimeout(r, 20))
  const bubble = body.children.find((c) => c.id === 'cp-widget-bubble')!
  const panel = body.children.find((c) => c.id === 'cp-widget-panel')!
  return {
    navigate: (to: string) => void (sandbox.location = { pathname: to }),
    events: () => counts.map((c) => c.event),
    counts,
    toggle: () => bubble.listeners.click(),
    say: (data: unknown, overrides: { origin?: string; source?: unknown } = {}) =>
      windowListeners.message({ source: panel.children[0].contentWindow, origin: 'https://app.test', data, ...overrides }),
  }
}

const question = (starter = false) => ({ type: 'answerloops:question', starter })

describe('widget.js usage totals', () => {
  it('sends nothing unless the lookup asks for it', async () => {
    const w = await load({})
    w.toggle()
    w.say(question())
    expect(w.counts).toEqual([])
  })

  it('counts shown, then opened once however often it is toggled', async () => {
    const w = await load({ countUsage: true })
    expect(w.events()).toEqual(['shown'])
    w.toggle()
    w.toggle()
    w.toggle()
    expect(w.events()).toEqual(['shown', 'opened'])
  })

  it.each([
    [false, 'asked_typed'],
    [true, 'asked_starter'],
  ])('counts the first question (starter: %s) as %s, then one follow-up', async (starter, first) => {
    const w = await load({ countUsage: true })
    w.toggle()
    w.say(question(starter))
    w.say(question())
    w.say(question(true))
    expect(w.events()).toEqual(['shown', 'opened', first, 'follow_up'])
  })

  it('keeps the area the page view started in', async () => {
    const w = await load({ countUsage: true, pathname: '/pricing' })
    w.navigate('/docs/quickstart')
    w.toggle()
    w.say(question())
    expect(w.counts.map((c) => c.area)).toEqual(['website', 'website', 'website'])
  })

  it('only listens to its own chat frame', async () => {
    const w = await load({ countUsage: true })
    w.toggle()
    w.say(question(), { source: {} })
    w.say(question(), { origin: 'https://elsewhere.test' })
    expect(w.events()).toEqual(['shown', 'opened'])
  })

  it.each([
    ['/', 'website'],
    ['/pricing', 'website'],
    ['/docs', 'docs'],
    ['/docs/quickstart', 'docs'],
    ['/docs-of-ours', 'website'],
  ])('puts %s under %s', async (pathname, area) => {
    const w = await load({ countUsage: true, pathname })
    expect(w.counts).toEqual([{ widgetId: TOKEN, event: 'shown', area }])
  })
})
