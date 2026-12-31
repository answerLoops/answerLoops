// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import { StrictMode } from 'react'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SiteChatPresence } from '@/components/site-chat-presence'

const mark = () => document.documentElement.dataset.siteChat

afterEach(() => {
  cleanup()
  delete document.documentElement.dataset.siteChat
})

describe('SiteChatPresence', () => {
  it('leaves the chat showing while the visitor is on the docs', () => {
    render(<SiteChatPresence />)
    expect(mark()).toBeUndefined()
  })

  it('marks the page once the visitor leaves the docs', () => {
    render(<SiteChatPresence />).unmount()
    expect(mark()).toBe('away')
  })

  it('brings the chat back when the visitor returns', () => {
    render(<SiteChatPresence />).unmount()
    render(<SiteChatPresence />)
    expect(mark()).toBeUndefined()
  })

  // Development runs every effect, its cleanup, then the effect again.
  it('keeps the chat showing through a StrictMode double mount, and still hides it on leaving', () => {
    const view = render(<SiteChatPresence />, { wrapper: StrictMode })
    expect(mark()).toBeUndefined()
    view.unmount()
    expect(mark()).toBe('away')
  })
})

describe('the away mark against the real widget', () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8')

  afterEach(() => {
    document.head.innerHTML = ''
    document.body.innerHTML = ''
  })

  // Selector matching, not computed style: happy-dom ignores specificity, so it
  // would let the widget's later `display:flex` win where a browser does not.
  // Asked through the document, since happy-dom's Element.matches keeps a stale
  // answer after an attribute on <html> changes.
  // A selector that matches only while away names the mark as well as the id,
  // which outranks the widget's own id-only rules.
  it('hides exactly what widget.js adds to the page, only while the visitor is away', async () => {
    const rule = read('app/globals.css').match(/(html\[data-site-chat='away'\][^{]*)\{([^}]*)\}/)
    expect(rule).not.toBeNull()
    const [, selector, declarations] = rule!
    expect(declarations.trim()).toBe('display: none;')

    const tag = document.createElement('script')
    tag.setAttribute('data-widget-id', 'a1'.repeat(24))
    tag.setAttribute('data-base-url', 'https://app.example.com')
    document.body.appendChild(tag)
    new Function('fetch', read('public/widget.js'))(() => Promise.resolve({ ok: false }))
    await vi.waitFor(() => expect(document.getElementById('cp-widget-panel')).not.toBeNull())

    const added = [...document.body.children].filter((el) => el !== tag)
    const hidden = () => {
      const matched = [...document.querySelectorAll(selector.trim())]
      return added.filter((el) => matched.includes(el)).map((el) => el.id)
    }

    // Testing Library mounts into its own container, after `added` was taken.
    const docs = render(<SiteChatPresence />)
    expect(hidden()).toEqual([])

    docs.unmount()
    expect(hidden()).toEqual(['cp-widget-bubble', 'cp-widget-panel'])

    render(<SiteChatPresence />)
    expect(hidden()).toEqual([])
  })
})
