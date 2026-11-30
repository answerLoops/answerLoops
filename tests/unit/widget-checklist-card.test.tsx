// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { ChecklistCard } from '@/app/widget/[widgetToken]/genui-cards'
import { CHECKLIST_ITEM_MAX_CHARS, GENUI_TOOL_NAMES, checklistSchema, parseGenuiResult } from '@/lib/widget/genui'
import { buildGenuiTools } from '@/lib/widget/genui-tools'
import { buildWidgetInstructions } from '@/lib/widget/instructions'

/**
 * The checklist card (#659): its shape (a title and 2 to 8 non-empty items),
 * the server tool (plain text only, figures from the knowledge base), the card
 * (tick and untick by tap or keyboard, read out as checked or not, nothing kept
 * or sent), and the assistant guidance telling it apart from steps.
 */

const data = { title: 'Before you start', items: ['An admin account', 'Your API key from Settings', '14 days of logs'] }

describe('checklistSchema', () => {
  it('takes a title and 2 to 8 items', () => {
    expect(checklistSchema.safeParse(data).success).toBe(true)
    expect(checklistSchema.safeParse({ title: 't', items: ['a', 'b'] }).success).toBe(true)
    expect(checklistSchema.safeParse({ title: 't', items: Array.from({ length: 8 }, (_, i) => `item ${i}`) }).success).toBe(true)
  })

  it('refuses fewer than 2 or more than 8 items, an empty or blank item, or a missing title', () => {
    expect(checklistSchema.safeParse({ title: 't', items: ['only one'] }).success).toBe(false)
    expect(checklistSchema.safeParse({ title: 't', items: Array.from({ length: 9 }, (_, i) => `item ${i}`) }).success).toBe(false)
    expect(checklistSchema.safeParse({ title: 't', items: ['a', ''] }).success).toBe(false)
    expect(checklistSchema.safeParse({ title: 't', items: ['a', '   '] }).success).toBe(false)
    expect(checklistSchema.safeParse({ title: ' ', items: ['a', 'b'] }).success).toBe(false)
    expect(checklistSchema.safeParse({ title: 't', items: ['a', 'x'.repeat(CHECKLIST_ITEM_MAX_CHARS + 1)] }).success).toBe(false)
  })

  it('draws nothing from a result that is refused or the wrong shape', () => {
    expect(parseGenuiResult(JSON.stringify({ ok: true, data }), checklistSchema)).toEqual(data)
    expect(parseGenuiResult(JSON.stringify({ ok: false }), checklistSchema)).toBeNull()
    expect(parseGenuiResult(JSON.stringify({ ok: true, data: { title: 't', items: ['one'] } }), checklistSchema)).toBeNull()
  })
})

describe('show_checklist', () => {
  const KB = 'You need an admin account and your API key from Settings. Logs are kept for 14 days.'
  type Exec = (input: unknown) => Promise<unknown>
  const run = (input: unknown, kb = KB) =>
    (buildGenuiTools(kb) as unknown as Record<string, { execute: Exec }>)[GENUI_TOOL_NAMES.checklist].execute(input)

  it('draws a checklist whose text is plain and whose figures are in the knowledge base', async () => {
    expect(await run(data)).toEqual({ ok: true, data })
  })

  it('refuses an item with a link or an email address in it, since items are plain text', async () => {
    expect(await run({ title: 'Before you start', items: ['An admin account', 'Read https://acme.test/setup'] })).toEqual({ ok: false })
    expect(await run({ title: 'Before you start', items: ['An admin account', 'See www.acme.test'] })).toEqual({ ok: false })
    expect(await run({ title: 'Before you start', items: ['An admin account', 'Write to help@acme.test'] })).toEqual({ ok: false })
  })

  it('refuses an item with a figure the knowledge base does not contain', async () => {
    expect(await run({ title: 'Before you start', items: ['An admin account', '30 days of logs'] })).toEqual({ ok: false })
  })

  it('tells the assistant when to use it, and to use steps when order matters', () => {
    const description = (buildGenuiTools(KB) as unknown as Record<string, { description: string }>)[GENUI_TOOL_NAMES.checklist].description
    expect(description).toMatch(/requirements, prerequisites or a before-you-start list/)
    expect(description).toMatch(/in any order/)
    expect(description).toMatch(/Use show_steps instead for actions to do one after another/)
    expect(description).toMatch(/no links/)
  })

  it('is described in the assistant guidance, apart from steps', () => {
    const text = buildWidgetInstructions({ orgName: 'Acme', answerScope: 'general', contextBlock: '', guidance: null })
    expect(text).toContain('show_checklist for things to have in place before starting (requirements or prerequisites, in any order; use show_steps when the order matters)')
  })
})

describe('ChecklistCard', () => {
  afterEach(() => vi.restoreAllMocks())

  const box = (name: string) => screen.getByRole('checkbox', { name })

  it('shows the title and every item as an unticked checkbox', () => {
    render(<ChecklistCard data={data} />)
    expect(screen.getByRole('region', { name: 'Before you start' })).toBeTruthy()
    expect(screen.getAllByRole('checkbox')).toHaveLength(3)
    for (const item of data.items) expect(box(item)).not.toBeChecked()
  })

  it('ticks and unticks an item when it is tapped', async () => {
    render(<ChecklistCard data={data} />)
    const user = userEvent.setup()
    await user.click(screen.getByText('An admin account'))
    expect(box('An admin account')).toBeChecked()
    expect(box('Your API key from Settings')).not.toBeChecked()
    await user.click(screen.getByText('An admin account'))
    expect(box('An admin account')).not.toBeChecked()
  })

  it('works with the keyboard: Tab to an item, Space to tick it', async () => {
    render(<ChecklistCard data={data} />)
    const user = userEvent.setup()
    await user.tab()
    expect(box('An admin account')).toHaveFocus()
    await user.keyboard(' ')
    expect(box('An admin account')).toBeChecked()
    await user.tab()
    expect(box('Your API key from Settings')).toHaveFocus()
  })

  it('keeps nothing: no request, no storage, and the ticks are gone when the card is drawn again', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    const { unmount } = render(<ChecklistCard data={data} />)
    await userEvent.setup().click(screen.getByText('An admin account'))
    expect(fetchSpy).not.toHaveBeenCalled()
    expect(setItem).not.toHaveBeenCalled()
    unmount()
    render(<ChecklistCard data={data} />)
    expect(box('An admin account')).not.toBeChecked()
  })

  it('uses the brand color for the box, a comfortable tap target and a clear focus ring', () => {
    render(<ChecklistCard data={data} />)
    const input = box('An admin account')
    expect(input.className).toContain('accent-brand-600')
    expect(input.className).toContain('focus-visible:ring-brand-focus')
    const row = input.closest('label')!
    expect(row.className).toContain('min-h-11')
    expect(row.className).toContain('has-[:focus-visible]:ring-brand-focus')
  })

  it('wraps long item text instead of cutting it off', () => {
    render(<ChecklistCard data={{ title: 'T', items: ['A'.repeat(150), 'B'] }} />)
    const text = screen.getByText('A'.repeat(150))
    expect(text.className).toContain('break-words')
    expect(text.className).not.toMatch(/truncate|line-clamp/)
  })
})
