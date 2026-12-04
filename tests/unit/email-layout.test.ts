import { describe, it, expect } from 'vitest'
import { escapeHtml, isSafeHref, renderEmail, type EmailBlock } from '@/lib/email/layout'

// The shared email layout: one list of blocks becomes an HTML part and a
// matching plain-text part. Every string is plain text, escaped in the HTML.

const HOSTILE = `<script>alert("x")</script> & 'quotes'`

describe('renderEmail: plain text part', () => {
  it('prints each block the way a person reads it in a text-only mail client', () => {
    const { text } = renderEmail([
      { type: 'badge', text: 'critical', tone: 'critical' },
      { type: 'heading', text: 'New ticket #12' },
      { type: 'paragraph', content: ['Hi ', { strong: 'Ada' }, ', see ', { text: 'the docs', href: 'https://docs.test/a' }, '.'] },
      { type: 'fields', rows: [{ label: 'From', value: 'Ada' }, { label: 'Summary', value: 'Export fails' }] },
      { type: 'list', items: [{ text: 'Ticket #1', href: 'https://app.test/tickets/1' }, 'plain item'] },
      { type: 'item', title: 'jane@customer.test', detail: 'Left their email.' },
      { type: 'quote', text: 'line one\nline two' },
      { type: 'button', label: 'View ticket', href: 'https://app.test/tickets/12' },
      { type: 'smallprint', content: ['Write to ', { text: 'support@acme.test', href: 'mailto:support@acme.test' }, '.'] },
    ])

    expect(text).toBe(
      [
        '[CRITICAL]',
        'New ticket #12',
        'Hi Ada, see the docs (https://docs.test/a).',
        'From: Ada\nSummary: Export fails',
        '- Ticket #1 (https://app.test/tickets/1)\n- plain item',
        '- jane@customer.test\n  Left their email.',
        '> line one\n> line two',
        'View ticket: https://app.test/tickets/12',
        'Write to support@acme.test.',
      ].join('\n\n') + '\n'
    )
  })

  it('does not repeat a link that sits right under its own button', () => {
    const url = 'https://app.test/tickets/12'
    const { text, html } = renderEmail([
      { type: 'button', label: 'View ticket', href: url },
      { type: 'url', href: url },
    ])
    expect(text.split(url)).toHaveLength(2)
    // The HTML still shows the bare link, for clients that hide buttons.
    expect(html.split(url).length).toBeGreaterThan(2)
  })

  it('keeps a bare link that is not a repeat of the button above it', () => {
    const { text } = renderEmail([
      { type: 'button', label: 'Open', href: 'https://a.test/one' },
      { type: 'url', href: 'https://a.test/two' },
    ])
    expect(text).toContain('https://a.test/two')
  })

  it('leaves visitor text untouched in the text part', () => {
    const { text } = renderEmail([{ type: 'paragraph', content: HOSTILE }])
    expect(text).toContain(HOSTILE)
  })
})

describe('renderEmail: HTML part', () => {
  const everyBlock = (s: string): EmailBlock[] => [
    { type: 'heading', text: s },
    { type: 'paragraph', content: [s, { strong: s }, { text: s, href: 'https://a.test/' }] },
    { type: 'badge', text: s },
    { type: 'fields', rows: [{ label: s, value: s }] },
    { type: 'list', items: [s] },
    { type: 'item', title: s, detail: s },
    { type: 'quote', text: s },
    { type: 'button', label: s, href: 'https://a.test/' },
    { type: 'url', href: `https://a.test/?q=${s}` },
    { type: 'smallprint', content: s },
  ]

  it('escapes every string in every block', () => {
    const { html } = renderEmail(everyBlock(HOSTILE))
    expect(html).not.toContain('<script>')
    expect(html).not.toContain(`"x"`)
    expect(html).toContain(escapeHtml(HOSTILE))
  })

  it('escapes a link address so it cannot break out of its attribute', () => {
    const { html } = renderEmail([{ type: 'button', label: 'Go', href: 'https://a.test/?x="><img src=x>' }])
    expect(html).not.toContain('"><img')
    expect(html).toContain('href="https://a.test/?x=&quot;&gt;&lt;img src=x&gt;"')
  })

  it('only makes web and mail links clickable', () => {
    for (const href of ['javascript:alert(1)', 'data:text/html,hi', '/relative/path', 'not a url']) {
      const { html, text } = renderEmail([
        { type: 'button', label: 'Go', href },
        { type: 'paragraph', content: { text: 'link', href } },
      ])
      expect(html, href).not.toContain('href=')
      expect(html).toContain('Go')
      expect(text).not.toContain(href.slice(0, 8))
    }
    for (const href of ['https://a.test/', 'http://localhost:3000/x', 'mailto:support@acme.test']) {
      expect(isSafeHref(href), href).toBe(true)
    }
  })

  it('shows the wordmark on system mail and leaves it off a personal note', () => {
    const blocks: EmailBlock[] = [{ type: 'paragraph', content: 'Hey,' }]
    expect(renderEmail(blocks).html).toContain('>answerLoops</p>')
    expect(renderEmail(blocks, 'personal').html).not.toContain('>answerLoops</p>')
    expect(renderEmail(blocks, 'personal').text).toBe('Hey,\n')
  })

  it('is a full document with no images, so nothing depends on images loading', () => {
    const { html } = renderEmail([{ type: 'heading', text: 'Hi' }])
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<meta charset="utf-8">')
    expect(html).not.toContain('<img')
  })

  it('colours a danger heading and a priority badge', () => {
    const { html } = renderEmail([
      { type: 'heading', text: 'Lost', tone: 'danger' },
      { type: 'badge', text: 'high', tone: 'high' },
    ])
    expect(html).toContain('color:#991b1b')
    expect(html).toContain('background:#ffedd5')
  })
})
