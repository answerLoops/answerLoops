// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { KeyFactsCard } from '@/app/widget/[widgetToken]/genui-cards'
import {
  GENUI_TOOL_NAMES,
  KEY_FACT_LABEL_MAX_CHARS,
  KEY_FACT_LABEL_WORD_MAX_CHARS,
  KEY_FACT_VALUE_MAX_CHARS,
  KEY_FACT_VALUE_WORD_MAX_CHARS,
  keyFactsSchema,
  parseGenuiResult,
} from '@/lib/widget/genui'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { buildWidgetInstructions } from '@/lib/widget/instructions'

/**
 * The key facts card (#657): its shape (2 to 4 facts, each a short value and a
 * short label), the server tool (every value holds a number, every number is
 * in the knowledge base, no links), the card (values large in the brand
 * color, labels read with their values, stacked on touch screens and side by
 * side with a mouse), and the assistant guidance.
 */

const data = {
  title: 'Support at a glance',
  facts: [
    { value: '24 hours', label: 'First response' },
    { value: '10 GB', label: 'Upload limit' },
    { value: '5 seats', label: 'Included on Pro' },
  ],
}

const facts = (n: number) => Array.from({ length: n }, (_, i) => ({ value: `${i + 1} GB`, label: `Fact ${i + 1}` }))

describe('keyFactsSchema', () => {
  it('takes 2 to 4 facts, with or without a title', () => {
    expect(keyFactsSchema.safeParse(data).success).toBe(true)
    expect(keyFactsSchema.safeParse({ facts: facts(2) }).success).toBe(true)
    expect(keyFactsSchema.safeParse({ facts: facts(4) }).success).toBe(true)
  })

  it('refuses a single fact, more than 4, a blank value or label, or one that is too long', () => {
    expect(keyFactsSchema.safeParse({ facts: facts(1) }).success).toBe(false)
    expect(keyFactsSchema.safeParse({ facts: facts(5) }).success).toBe(false)
    expect(keyFactsSchema.safeParse({ facts: [{ value: ' ', label: 'a' }, ...facts(1)] }).success).toBe(false)
    expect(keyFactsSchema.safeParse({ facts: [{ value: '1 GB', label: '  ' }, ...facts(1)] }).success).toBe(false)
    expect(keyFactsSchema.safeParse({ facts: [{ value: '1'.repeat(KEY_FACT_VALUE_MAX_CHARS + 1), label: 'a' }, ...facts(1)] }).success).toBe(false)
    expect(keyFactsSchema.safeParse({ facts: [{ value: '1 GB', label: 'a'.repeat(KEY_FACT_LABEL_MAX_CHARS + 1) }, ...facts(1)] }).success).toBe(false)
    expect(keyFactsSchema.safeParse({ title: ' ', facts: facts(2) }).success).toBe(false)
  })

  it('refuses a word too long to fit beside the other facts, in a value or a label', () => {
    const value = (v: string) => keyFactsSchema.safeParse({ facts: [{ value: v, label: 'a' }, ...facts(1)] }).success
    const label = (l: string) => keyFactsSchema.safeParse({ facts: [{ value: '1 GB', label: l }, ...facts(1)] }).success
    expect(value(`1${'0'.repeat(KEY_FACT_VALUE_WORD_MAX_CHARS - 1)} GB`)).toBe(true)
    expect(value(`1${'0'.repeat(KEY_FACT_VALUE_WORD_MAX_CHARS)} GB`)).toBe(false)
    expect(value('1,000,000 requests')).toBe(true)
    // A no-break space does not end a word, since a line can't break there.
    expect(value('100\u00a0requests\u00a0per')).toBe(false)
    expect(label('Rate\u00a0limit\u00a0for\u00a0each\u00a0key')).toBe(false)
    expect(label('a'.repeat(KEY_FACT_LABEL_WORD_MAX_CHARS))).toBe(true)
    expect(label('a'.repeat(KEY_FACT_LABEL_WORD_MAX_CHARS + 1))).toBe(false)
  })

  it('draws nothing from a result that is refused or the wrong shape', () => {
    expect(parseGenuiResult(JSON.stringify({ ok: true, data }), keyFactsSchema)).toEqual(data)
    expect(parseGenuiResult(JSON.stringify({ ok: false }), keyFactsSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { facts: facts(1) } }), keyFactsSchema)).toBeNull()
  })
})

describe('show_key_facts', () => {
  const KB = 'We reply to every ticket within 24 hours. Uploads are limited to 10 GB per file. The Pro plan includes 5 seats.'
  type Exec = (input: unknown) => Promise<unknown>
  const run = (input: unknown, kb = KB) =>
    (buildGenuiTools(kb) as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.keyFacts].execute(input)

  it('draws facts whose numbers are all in the knowledge base', async () => {
    expect(await run(data)).toEqual({ ok: true, data })
  })

  it('refuses the card when any number is not in the knowledge base, in a value, a label or the title', async () => {
    expect(await run({ facts: [{ value: '24 hours', label: 'First response' }, { value: '20 GB', label: 'Upload limit' }] })).toEqual({ ok: false })
    expect(await run({ facts: [{ value: '24 hours', label: 'First response' }, { value: '10 GB', label: 'Limit on 3 plans' }] })).toEqual({ ok: false })
    expect(await run({ title: 'Our 2 promises', facts: [{ value: '24 hours', label: 'First response' }, { value: '10 GB', label: 'Upload limit' }] })).toEqual({ ok: false })
  })

  it('refuses a value with no number in it, so the card is only ever numbers', async () => {
    expect(await run({ facts: [{ value: '24 hours', label: 'First response' }, { value: 'Unlimited', label: 'Projects' }] })).toEqual({ ok: false })
  })

  it('refuses a fact with a link or an email address, since the card is plain text', async () => {
    expect(await run({ facts: [{ value: '24 hours', label: 'See https://acme.test' }, { value: '10 GB', label: 'Upload limit' }] })).toEqual({ ok: false })
    expect(await run({ facts: [{ value: '24 hours', label: 'help@acme.test' }, { value: '10 GB', label: 'Upload limit' }] })).toEqual({ ok: false })
  })

  it('tells the assistant when to use it, and not for one number or a comparison', () => {
    const description = (buildGenuiTools(KB) as unknown as Record<string, { description: string }>)[GENUI_TOOL_NAMES.keyFacts].description
    expect(description).toMatch(/two to four concrete numbers that answer the question/)
    expect(description).toMatch(/Do not use it for a single number/)
    expect(description).toMatch(/compare options side by side/)
    expect(description).toMatch(/must appear in the knowledge base context/)
    expect(description).toMatch(/at most one component per reply/)
  })

  it('is described in the assistant guidance beside the other cards', () => {
    const text = buildWidgetInstructions({ orgName: 'Acme', answerScope: 'general', contextBlock: '', guidance: null })
    expect(text).toContain(
      'show_key_facts for two to four important numbers from the knowledge base that answer the question (limits, response times, sizes or counts; not for a single number or for comparing options)'
    )
  })
})

describe('KeyFactsCard', () => {
  it('shows each value with its label, read out together as a description list', () => {
    render(<KeyFactsCard data={data} />)
    const card = screen.getByRole('region', { name: 'Support at a glance' })
    const terms = within(card).getAllByRole('term').map((t) => t.textContent)
    const values = within(card).getAllByRole('definition').map((d) => d.textContent)
    expect(terms).toEqual(['First response', 'Upload limit', 'Included on Pro'])
    expect(values).toEqual(['24 hours', '10 GB', '5 seats'])
    // Each label comes right before its value, so it is read as "First response, 24 hours".
    for (const term of within(card).getAllByRole('term')) {
      expect(term.nextElementSibling?.tagName).toBe('DD')
    }
  })

  it('names the card even without a title', () => {
    render(<KeyFactsCard data={{ facts: facts(2) }} />)
    expect(screen.getByRole('region', { name: 'Key facts' })).toBeTruthy()
    expect(screen.queryByRole('heading')).toBeNull()
  })

  it('shows the values large, in the readable brand color, above their labels', () => {
    render(<KeyFactsCard data={data} />)
    const value = screen.getByText('24 hours')
    expect(value.className).toContain('text-brand-link')
    expect(value.className).toContain('text-lg')
    expect(value.parentElement!.className).toContain('flex-col-reverse')
  })

  it('stacks the facts on a touch screen and sets them side by side with a mouse: two or three share a row, four sit two by two', () => {
    const layout = (n: number) => {
      const { container, unmount } = render(<KeyFactsCard data={{ facts: facts(n) }} />)
      const list = container.querySelector('dl')!.className
      const fact = container.querySelector('dl > div')!.className
      unmount()
      return { list, fact }
    }
    for (const n of [2, 3, 4]) {
      const { list, fact } = layout(n)
      expect(list).toMatch(/(^| )flex-col( |$)/)
      expect(list).toContain('pointer-fine:flex-row')
      expect(list).toContain('pointer-fine:flex-wrap')
      // Never narrower than its longest word, so a word is not split to fit.
      expect(fact).toContain('pointer-fine:min-w-min')
      expect(fact).toContain('pointer-fine:grow')
    }
    expect(layout(2).fact).toContain('pointer-fine:basis-0')
    expect(layout(3).fact).toContain('pointer-fine:basis-0')
    expect(layout(4).fact).toContain('pointer-fine:basis-[calc(50%-0.25rem)]')
  })

  it('wraps a long value or label instead of cutting it off', () => {
    render(<KeyFactsCard data={{ facts: [{ value: '100 requests per minute', label: 'Rate limit for each API key, any plan' }, ...facts(1)] }} />)
    for (const text of ['100 requests per minute', 'Rate limit for each API key, any plan']) {
      const el = screen.getByText(text)
      expect(el.className).toContain('break-words')
      expect(el.className).not.toMatch(/truncate|line-clamp|whitespace-nowrap/)
    }
  })
})
