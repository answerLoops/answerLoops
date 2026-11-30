// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import type { Message } from '@ag-ui/client'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Source links under widget replies (#668): the owner's switch (off unless
 * explicitly on), which supplied articles get a link (published, current,
 * imported from an https web page, one link per page, at most three, in the
 * order used), how the links join the end of the reply's stream, and the row
 * itself (plain-text titles, https only, new tab, wraps).
 */

const h = vi.hoisted(() => ({ orgHasFeature: vi.fn() }))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: h.orgHasFeature }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: () => { throw new Error('no database in this test') } }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import {
  findSourceLinks,
  pickSourceLinks,
  shortenTitle,
  sourceLinksAvailable,
  withSourceLinks,
  type SourceLinkCandidate,
} from '@/lib/widget/source-links'
import { readSourceLinksEnabled, readWidgetAppearance, serializeSourceLinksEnabled } from '@/lib/widget/appearance'
import { SOURCE_LINKS_MAX, SOURCE_LINKS_TOOL_NAME, SOURCE_LINK_TITLE_MAX_CHARS, parseGenuiResult, sourceLinksSchema } from '@/lib/widget/genui'
import { latestFollowUpCallId } from '@/lib/widget/follow-up-thread'
import { speakerOf } from '@/lib/widget/thread-layout'
import { SourceLinksRow } from '@/app/widget/[widgetToken]/genui-cards'

beforeEach(() => vi.clearAllMocks())

describe('the owner switch', () => {
  it('is off unless explicitly on', () => {
    for (const on of [true, 'true', 'on', '1', ' ON ']) expect(readSourceLinksEnabled(on), String(on)).toBe(true)
    for (const off of [false, null, undefined, '', 'false', 'off', '0', 'yes', 1]) expect(readSourceLinksEnabled(off), String(off)).toBe(false)
    expect(readWidgetAppearance({}).sourceLinksEnabled).toBe(false)
    expect(readWidgetAppearance({ sourceLinksEnabled: true }).sourceLinksEnabled).toBe(true)
  })

  it('stores true when on and NULL (the default, off) otherwise', () => {
    expect(serializeSourceLinksEnabled(true)).toBe(true)
    expect(serializeSourceLinksEnabled(false)).toBeNull()
  })

  it('needs both the switch and a plan with widget customization', async () => {
    h.orgHasFeature.mockResolvedValue(true)
    expect(await sourceLinksAvailable({ id: 5, sourceLinksEnabled: true })).toBe(true)
    expect(h.orgHasFeature).toHaveBeenCalledWith(5, 'white_label_widget')
    h.orgHasFeature.mockResolvedValue(false)
    expect(await sourceLinksAvailable({ id: 5, sourceLinksEnabled: true })).toBe(false)
    h.orgHasFeature.mockClear()
    expect(await sourceLinksAvailable({ id: 5, sourceLinksEnabled: false })).toBe(false)
    // Switched off, the plan is not even looked up.
    expect(h.orgHasFeature).not.toHaveBeenCalled()
  })
})

describe('which articles get a link', () => {
  const page = (id: number, url: string, extra: Partial<SourceLinkCandidate> = {}): SourceLinkCandidate => ({
    id,
    title: `Article ${id}`,
    published: 1,
    reviewState: 'current',
    sourceType: 'url',
    sourceName: url,
    ...extra,
  })

  it('links published articles imported from an https page, in the order the answer used them', () => {
    const rows = [page(1, 'https://docs.acme.test/a'), page(2, 'https://docs.acme.test/b')]
    expect(pickSourceLinks([2, 1], rows)).toEqual([
      { title: 'Article 2', url: 'https://docs.acme.test/b' },
      { title: 'Article 1', url: 'https://docs.acme.test/a' },
    ])
  })

  it('leaves out unpublished, superseded, uploaded, hand-written and ticket articles entirely', () => {
    const rows = [
      page(1, 'https://docs.acme.test/unpublished', { published: 0 }),
      page(2, 'https://docs.acme.test/old', { reviewState: 'superseded' }),
      page(3, 'guide.pdf', { sourceType: 'pdf' }),
      page(4, '', { sourceType: null, sourceName: null }),
      page(5, 'acme/docs', { sourceType: 'github' }),
      page(6, 'https://docs.acme.test/kept'),
    ]
    expect(pickSourceLinks([1, 2, 3, 4, 5, 6], rows)).toEqual([{ title: 'Article 6', url: 'https://docs.acme.test/kept' }])
  })

  it('only links articles imported from a web page, even when another kind of source has an https name', () => {
    const rows = [
      page(1, 'https://www.notion.so/acme/Pricing', { sourceType: 'notion' }),
      page(2, 'https://github.com/acme/docs', { sourceType: 'github' }),
      page(3, 'https://docs.acme.test/pricing'),
    ]
    expect(pickSourceLinks([1, 2, 3], rows)).toEqual([{ title: 'Article 3', url: 'https://docs.acme.test/pricing' }])
  })

  it('keeps an article that is waiting for review, like the chat does when answering', () => {
    expect(pickSourceLinks([1], [page(1, 'https://docs.acme.test/a', { reviewState: 'needs_review' })])).toHaveLength(1)
  })

  it('only links https addresses without credentials', () => {
    const rows = [
      page(1, 'http://docs.acme.test/a'),
      page(2, 'javascript:alert(1)'),
      page(3, 'https://user:pass@docs.acme.test/c'),
      page(4, 'not a url'),
    ]
    expect(pickSourceLinks([1, 2, 3, 4], rows)).toEqual([])
  })

  it('links a page once even when the answer used several of its sections, and stops at three', () => {
    const rows = [
      page(1, 'https://docs.acme.test/a'),
      page(2, 'https://docs.acme.test/a'),
      page(3, 'https://docs.acme.test/b'),
      page(4, 'https://docs.acme.test/c'),
      page(5, 'https://docs.acme.test/d'),
    ]
    const links = pickSourceLinks([1, 2, 3, 4, 5], rows)
    expect(links.map((l) => l.url)).toEqual(['https://docs.acme.test/a', 'https://docs.acme.test/b', 'https://docs.acme.test/c'])
    expect(SOURCE_LINKS_MAX).toBe(3)
  })

  it('ignores an id it has no row for', () => {
    expect(pickSourceLinks([9], [page(1, 'https://docs.acme.test/a')])).toEqual([])
  })

  it('shortens a long title on a word boundary and collapses spacing', () => {
    expect(shortenTitle('  Pricing  ›   Pro  ')).toBe('Pricing › Pro')
    const long = 'Getting started with the widget on your own website and every setting it has'.repeat(2)
    const short = shortenTitle(long)
    expect(short.length).toBeLessThanOrEqual(SOURCE_LINK_TITLE_MAX_CHARS)
    expect(short.endsWith('…')).toBe(true)
    expect(short).not.toMatch(/ …$/)
    expect(shortenTitle('x'.repeat(200)).length).toBe(SOURCE_LINK_TITLE_MAX_CHARS)
  })

  it('looks nothing up for no articles, and gives no links when the lookup fails', async () => {
    expect(await findSourceLinks(5, [])).toEqual([])
    // The database here throws: the reply must still finish, just without links.
    expect(await findSourceLinks(5, [1, 2])).toEqual([])
  })
})

describe('adding the links to the end of the reply', () => {
  const FINISH = { type: 'finish' }
  const collect = async (stream: AsyncIterable<unknown>) => {
    const out: unknown[] = []
    for await (const c of stream) out.push(c)
    return out
  }
  async function* chunks(...items: unknown[]) {
    for (const i of items) yield i
  }
  const LINKS = [{ title: 'Reset', url: 'https://docs.acme.test/reset' }]

  it('puts one tool call and its result just before the finish, after everything else', async () => {
    const load = vi.fn(async () => LINKS)
    const out = await collect(withSourceLinks(chunks({ type: 'text-delta', text: 'Hi' }, FINISH), load, () => 'x'))
    expect(out).toEqual([
      { type: 'text-delta', text: 'Hi' },
      { type: 'tool-call', toolCallId: 'sources-x', toolName: SOURCE_LINKS_TOOL_NAME, input: {} },
      { type: 'tool-result', toolCallId: 'sources-x', toolName: SOURCE_LINKS_TOOL_NAME, output: { ok: true, data: { links: LINKS } } },
      FINISH,
    ])
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('reads the articles only when the reply finishes, so searches made during it count', async () => {
    const order: string[] = []
    async function* stream() {
      order.push('text')
      yield { type: 'text-delta', text: 'Hi' }
      order.push('finish')
      yield FINISH
    }
    await collect(withSourceLinks(stream(), async () => (order.push('load'), LINKS)))
    expect(order).toEqual(['text', 'finish', 'load'])
  })

  it('adds nothing when there are no links, or when the reply never finishes', async () => {
    expect(await collect(withSourceLinks(chunks({ type: 'text-delta', text: 'Hi' }, FINISH), async () => []))).toEqual([
      { type: 'text-delta', text: 'Hi' },
      FINISH,
    ])
    const load = vi.fn(async () => LINKS)
    expect(await collect(withSourceLinks(chunks({ type: 'text-delta', text: 'Hi' }), load))).toEqual([{ type: 'text-delta', text: 'Hi' }])
    expect(load).not.toHaveBeenCalled()
  })

  it('adds the links once, even if a second finish comes through', async () => {
    const out = await collect(withSourceLinks(chunks(FINISH, FINISH), async () => LINKS))
    expect(out.filter((c) => (c as { type: string }).type === 'tool-call')).toHaveLength(1)
  })
})

describe('the Sources row is not a card', () => {
  const call = (id: string, name: string) => ({ id, type: 'function' as const, function: { name, arguments: '{}' } })

  it('does not stop follow-up suggestions on the same reply', () => {
    const messages: Message[] = [
      { id: 'u', role: 'user', content: 'q' },
      { id: 'a', role: 'assistant', content: 'answer', toolCalls: [call('f1', 'show_follow_ups'), call('s1', SOURCE_LINKS_TOOL_NAME)] },
      { id: 't1', role: 'tool', toolCallId: 'f1', content: '{}' },
      { id: 't2', role: 'tool', toolCallId: 's1', content: '{}' },
    ]
    expect(latestFollowUpCallId(messages)).toBe('f1')
  })

  it('does not make an empty reply count as one', () => {
    expect(speakerOf({ id: 'a', role: 'assistant', content: '', toolCalls: [call('s1', SOURCE_LINKS_TOOL_NAME)] })).toBeNull()
    expect(speakerOf({ id: 'a', role: 'assistant', content: '', toolCalls: [call('c1', 'show_steps')] })).toBe('assistant')
  })
})

describe('SourceLinksRow', () => {
  const data = {
    links: [
      { title: 'Reset your password', url: 'https://docs.acme.test/reset' },
      { title: '<b>Billing</b> › Plans and prices for every team size', url: 'https://docs.acme.test/billing' },
    ],
  }

  it('lists each link with its title as plain text, opening in a new tab', () => {
    render(<SourceLinksRow data={data} />)
    const nav = screen.getByRole('navigation', { name: 'Sources' })
    const links = within(nav).getAllByRole('link')
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['https://docs.acme.test/reset', 'https://docs.acme.test/billing'])
    for (const a of links) {
      expect(a.getAttribute('target')).toBe('_blank')
      expect(a.getAttribute('rel')).toBe('noopener noreferrer')
      expect(a.textContent).toContain('(opens in a new tab)')
    }
    // Markup in a title is shown as text, never turned into elements.
    expect(nav.querySelector('b')).toBeNull()
    expect(screen.getByText('<b>Billing</b> › Plans and prices for every team size')).toBeTruthy()
  })

  it('uses the readable brand color with a clear focus ring, and wraps instead of scrolling sideways', () => {
    render(<SourceLinksRow data={data} />)
    const a = screen.getAllByRole('link')[0]
    expect(a.className).toContain('text-brand-link')
    expect(a.className).toContain('focus-visible:ring-brand-focus')
    // The link itself is the tap target, at least 24px tall.
    expect(a.className).toContain('inline-block')
    expect(a.className).toContain('min-h-6')
    expect(screen.getByRole('list').className).toContain('flex-wrap')
    // A title with no spaces still breaks to fit, and the link can shrink inside its row.
    expect(a.className).toContain('[overflow-wrap:anywhere]')
    expect(a.className).toContain('min-w-0')
  })

  it('draws a link only for an https address, and nothing at all when none is usable', () => {
    const { container, rerender } = render(
      <SourceLinksRow data={{ links: [{ title: 'Bad', url: 'javascript:alert(1)' }, { title: 'Good', url: 'https://docs.acme.test/g' }] }} />
    )
    expect(screen.getAllByRole('link')).toHaveLength(1)
    rerender(<SourceLinksRow data={{ links: [{ title: 'Bad', url: 'http://docs.acme.test/b' }] }} />)
    expect(container.querySelector('nav')).toBeNull()
  })

  it('only draws a result in the right shape: one to three links', () => {
    const ok = JSON.stringify({ ok: true, data })
    expect(parseGenuiResult(ok, sourceLinksSchema)).toEqual(data)
    const four = { links: Array.from({ length: 4 }, (_, i) => ({ title: `t${i}`, url: `https://docs.acme.test/${i}` })) }
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: four }), sourceLinksSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { links: [] } }), sourceLinksSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: false }), sourceLinksSchema)).toBeNull()
  })
})

describe('migration 0092 and its wiring', () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8')
  const sql = read('drizzle/0092_widget_source_links.sql')

  it('adds one nullable switch column, so every existing widget stays as it is', () => {
    expect(sql).toMatch(/ALTER TABLE orgs ADD COLUMN IF NOT EXISTS widget_source_links_enabled BOOLEAN;/)
    expect(sql).not.toMatch(/NOT NULL/)
    expect(sql).not.toMatch(/DEFAULT/)
    expect((sql.match(/IF NOT EXISTS/g) ?? []).length).toBe(1)
  })

  it('is the only file with its number', () => {
    expect(fs.readdirSync(path.join(process.cwd(), 'drizzle')).filter((f) => f.startsWith('0092_'))).toEqual(['0092_widget_source_links.sql'])
  })

  it('is declared in the schema, read and written by the queries, and saved and reset by the actions', () => {
    expect(read('lib/db/schema.ts')).toContain("widgetSourceLinksEnabled: boolean('widget_source_links_enabled')")
    const queries = read('lib/db/queries/widgets.ts')
    expect(queries).toContain('widget_source_links_enabled: orgs.widgetSourceLinksEnabled')
    expect(queries).toContain('sourceLinksEnabled: orgs.widgetSourceLinksEnabled')
    expect(queries).toContain('serializeSourceLinksEnabled(')
    const actions = read('lib/actions/widget.ts')
    expect(actions).toContain("readSourceLinksEnabled(formData.get('sourceLinksEnabled'))")
    expect(actions).toContain('sourceLinksEnabled: false')
  })

  it('reaches the panel only on a plan with customization', () => {
    const page = read('app/widget/[widgetToken]/page.tsx')
    expect(page).toContain('sourceLinksEnabled={appearance?.sourceLinksEnabled ?? false}')
    expect(page).toContain('const appearance = whiteLabel ? org.widget_appearance : null')
  })
})
