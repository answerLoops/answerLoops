// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render } from '@testing-library/react'
import { ChatMarkdown } from '@/app/widget/[widgetToken]/chat-markdown'

/**
 * The assistant's reply text in the widget bubble. Light formatting must show
 * as formatting, and anything beyond that small set must stay inert, because
 * the model's output is rendered on a customer's page.
 */
function html(text: string) {
  return render(<ChatMarkdown text={text} />).container.innerHTML
}

describe('ChatMarkdown', () => {
  it('renders bold and inline code instead of showing the markers', () => {
    const out = html('Use **Add to Slack** and watch for `invalid_state`.')
    expect(out).toContain('<strong')
    expect(out).toContain('Add to Slack')
    expect(out).toContain('<code')
    expect(out).not.toContain('**')
    expect(out).not.toContain('`')
  })

  it('renders short lists', () => {
    const out = html('- one\n- two')
    expect(out).toContain('<ul')
    expect(out.match(/<li/g)).toHaveLength(2)
  })

  it('opens links in a new tab without leaking the opener', () => {
    const out = html('See [the docs](https://answerloops.com/docs).')
    expect(out).toContain('href="https://answerloops.com/docs"')
    expect(out).toContain('target="_blank"')
    expect(out).toContain('noopener')
  })

  it('drops links that are not http or https but keeps their text', () => {
    const out = html('[click](javascript:alert(1)) and [mail](mailto:a@b.co)')
    expect(out).not.toContain('<a')
    expect(out).not.toContain('javascript:')
    expect(out).toContain('click')
  })

  it('never renders images, headings or raw HTML', () => {
    const { container } = render(
      <ChatMarkdown text={'![x](https://evil.test/p.png)\n\n# Big\n\n<script>alert(1)</script><img src=x onerror=alert(1)>'} />
    )
    // Real elements only: the raw HTML is shown as inert text, never parsed.
    expect(container.querySelector('img, h1, script, iframe')).toBeNull()
    expect(container.querySelector('[onerror]')).toBeNull()
  })

  // The reply that showed one run of pipes: a model asked for "a chart of
  // integrations" wrote a Markdown table, and the bubble had no table support.
  const TABLE = [
    'Here they are:',
    '',
    '| Category | Integrations | What they are for |',
    '|---|---|---|',
    '| Chat and community | Discord, Slack | Answer in servers and channels |',
    '| Forums | Discourse | Reply to forum topics |',
  ].join('\n')

  it('draws a Markdown table as a table, with column headings, instead of a line of pipes', () => {
    const { container } = render(<ChatMarkdown text={TABLE} />)
    const table = container.querySelector('table')!
    expect(table).not.toBeNull()
    expect([...table.querySelectorAll('th')].map((th) => th.textContent)).toEqual(['Category', 'Integrations', 'What they are for'])
    expect(table.querySelectorAll('th[scope="col"]')).toHaveLength(3)
    const rows = [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent))
    expect(rows).toEqual([
      ['Chat and community', 'Discord, Slack', 'Answer in servers and channels'],
      ['Forums', 'Discourse', 'Reply to forum topics'],
    ])
    expect(container.textContent).not.toContain('|')
    expect(container.textContent).not.toContain('---')
  })

  it('puts the table in its own box that scrolls sideways and can be reached by keyboard', () => {
    const { container } = render(<ChatMarkdown text={TABLE} />)
    const box = container.querySelector('[data-testid="reply-table"]')!
    expect(box.querySelector('table')).not.toBeNull()
    expect(box.className).toContain('overflow-x-auto')
    expect(box.getAttribute('tabindex')).toBe('0')
  })

  it('keeps the formatting it allows inside a table cell, and nothing more', () => {
    const { container } = render(
      <ChatMarkdown text={'| A | B |\n|---|---|\n| **bold** | ![x](https://evil.test/p.png) [ok](https://a.test) |'} />
    )
    expect(container.querySelector('td strong')?.textContent).toBe('bold')
    expect(container.querySelector('td a')?.getAttribute('href')).toBe('https://a.test')
    expect(container.querySelector('img')).toBeNull()
  })

  it('keeps a fenced code block on its own lines in a box, not run together as inline code', () => {
    const fence = '```mermaid\nflowchart LR\n  A --> B\n  B --> C\n```'
    const { container } = render(<ChatMarkdown text={fence} />)
    const pre = container.querySelector('pre')!
    expect(pre).not.toBeNull()
    expect(pre.querySelector('code')?.textContent).toBe('flowchart LR\n  A --> B\n  B --> C\n')
    expect(pre.className).toContain('whitespace-pre')
    expect(pre.className).toContain('overflow-x-auto')
    // The code is shown as text, never drawn or run.
    expect(container.querySelector('svg, script')).toBeNull()
  })

  it('still shows inline code inline', () => {
    const { container } = render(<ChatMarkdown text={'Run `pnpm dev` first.'} />)
    expect(container.querySelector('pre')).toBeNull()
    expect(container.querySelector('p code')?.textContent).toBe('pnpm dev')
  })

  it('shows the words of the other GitHub-style extras as plain text, with no checkbox or footnote markup', () => {
    const { container } = render(<ChatMarkdown text={'- [x] done\n\n~~old~~ new[^1]\n\n[^1]: A note.'} />)
    expect(container.querySelector('input, del, sup, section, h2')).toBeNull()
    expect(container.textContent).toContain('done')
    expect(container.textContent).toContain('old')
    // A footnote's in-page link is not http or https, so it stays text.
    expect(container.querySelector('a[href^="#"]')).toBeNull()
  })

  it('turns a written-out web address into a safe link that opens in a new tab', () => {
    const { container } = render(<ChatMarkdown text={'Read https://answerloops.com/docs for more.'} />)
    const a = container.querySelector('a')!
    expect(a.getAttribute('href')).toBe('https://answerloops.com/docs')
    expect(a.getAttribute('target')).toBe('_blank')
    expect(a.getAttribute('rel')).toContain('noopener')
  })
})
