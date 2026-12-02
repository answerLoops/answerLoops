// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Bubble side (#351): the chat bubble and window sit in the bottom right
 * (the default, and for Standard) or the bottom left, chosen on the appearance
 * settings (Pro and above), stored as NULL for right, and shown on that side
 * in the live preview.
 */

const h = vi.hoisted(() => ({ saveWidgetAppearanceAction: vi.fn(), resetWidgetAppearanceAction: vi.fn() }))
vi.mock('@/lib/actions/widget', () => ({
  saveWidgetAppearanceAction: h.saveWidgetAppearanceAction,
  resetWidgetAppearanceAction: h.resetWidgetAppearanceAction,
}))
vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))

import {
  EMPTY_WIDGET_APPEARANCE,
  WIDGET_BUBBLE_SIDES,
  readBubbleSide,
  readWidgetAppearance,
  serializeBubbleSide,
} from '@/lib/widget/appearance'
import { WidgetAppearanceSettings } from '@/components/settings/widget-appearance'
import { WidgetPreview } from '@/components/settings/widget-preview'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8')
const NONE = { ...EMPTY_WIDGET_APPEARANCE }

beforeEach(() => vi.clearAllMocks())

describe('the bubble side setting', () => {
  it('is right unless left is chosen, and is stored as NULL for right', () => {
    expect(WIDGET_BUBBLE_SIDES).toEqual(['right', 'left'])
    expect(readBubbleSide('left')).toBe('left')
    expect(readBubbleSide(' LEFT ')).toBe('left')
    for (const raw of [null, undefined, '', 'center', 'right', 1]) expect(readBubbleSide(raw), String(raw)).toBe('right')
    expect(serializeBubbleSide('right')).toBeNull()
    expect(serializeBubbleSide('left')).toBe('left')
    expect(readWidgetAppearance({}).bubbleSide).toBe('right')
    expect(readWidgetAppearance({ bubbleSide: 'left' }).bubbleSide).toBe('left')
  })

  it('uses the same two names as the embed script', () => {
    expect(read('public/widget.js')).toContain("var SIDES = { right: 'right', left: 'left' };")
  })
})

describe('migration 0099 and its wiring', () => {
  it('adds one nullable text column, so every existing widget stays on the right', () => {
    const sql = read('drizzle/0099_widget_bubble_side.sql')
    expect(sql).toMatch(/ALTER TABLE orgs ADD COLUMN IF NOT EXISTS widget_bubble_side TEXT;/)
    expect(sql).not.toMatch(/NOT NULL|DEFAULT/)
    expect(fs.readdirSync(path.join(process.cwd(), 'drizzle')).filter((f) => f.startsWith('0099_'))).toEqual(['0099_widget_bubble_side.sql'])
  })

  it('is declared, read, written, saved, reset and served to the embed script', () => {
    expect(read('lib/db/schema.ts')).toContain("widgetBubbleSide: text('widget_bubble_side')")
    const queries = read('lib/db/queries/widgets.ts')
    expect(queries).toContain('widget_bubble_side: orgs.widgetBubbleSide')
    expect(queries).toContain('bubbleSide: orgs.widgetBubbleSide')
    expect(queries).toContain('serializeBubbleSide(')
    const actions = read('lib/actions/widget.ts')
    expect(actions).toContain("readBubbleSide(formData.get('bubbleSide'))")
    expect(actions).toContain("bubbleSide: 'right'")
    expect(read('app/api/widget/config/route.ts')).toContain('bubbleSide: org.widget_appearance.bubbleSide')
  })
})

describe('the bubble position control', () => {
  const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(`^${name}`, 'i') }) as HTMLInputElement

  it('offers bottom right and bottom left, right selected by default, with help text', () => {
    render(<WidgetAppearanceSettings canManage customizationAvailable initialAppearance={NONE} />)
    expect(radio('bottom right').checked).toBe(true)
    expect(radio('bottom left').checked).toBe(false)
    expect(radio('bottom left').getAttribute('aria-describedby')).toBe('widget-bubble-side-help')
    expect(document.getElementById('widget-bubble-side-help')!.textContent).toMatch(/corner of your site/)
  })

  it('sends the chosen side with Save and moves the preview straight away', async () => {
    h.saveWidgetAppearanceAction.mockResolvedValue({ appearance: { ...NONE, bubbleSide: 'left' } })
    render(<WidgetAppearanceSettings canManage customizationAvailable initialAppearance={NONE} />)
    const user = userEvent.setup()
    const save = screen.getByRole('button', { name: /save appearance/i }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await user.click(radio('bottom left'))
    expect(screen.getByTestId('widget-preview-panel').getAttribute('data-bubble-side')).toBe('left')
    expect(screen.getByTestId('widget-preview-bubble').getAttribute('data-bubble-side')).toBe('left')
    // The choice is marked by a check as well as color.
    expect(radio('bottom left').closest('label')!.querySelector('svg')).not.toBeNull()
    expect(radio('bottom right').closest('label')!.querySelector('svg')).toBeNull()
    expect(save.disabled).toBe(false)
    expect(h.saveWidgetAppearanceAction).not.toHaveBeenCalled()
    await user.click(save)
    await waitFor(() => expect(h.saveWidgetAppearanceAction).toHaveBeenCalled())
    expect((h.saveWidgetAppearanceAction.mock.calls[0][1] as FormData).get('bubbleSide')).toBe('left')
    await waitFor(() => expect(save.disabled).toBe(true))
  })

  it('counts the left side as something to reset, and Reset brings back the right', async () => {
    h.resetWidgetAppearanceAction.mockResolvedValue({ appearance: NONE })
    render(<WidgetAppearanceSettings canManage customizationAvailable initialAppearance={{ ...NONE, bubbleSide: 'left' }} />)
    expect(radio('bottom left').checked).toBe(true)
    const reset = screen.getByRole('button', { name: /reset to default/i }) as HTMLButtonElement
    expect(reset.disabled).toBe(false)
    await userEvent.setup().click(reset)
    await waitFor(() => expect(radio('bottom right').checked).toBe(true))
  })

  it('is locked on a plan without customization and for a member', () => {
    const { unmount } = render(<WidgetAppearanceSettings canManage customizationAvailable={false} initialAppearance={NONE} />)
    expect(radio('bottom left').disabled).toBe(true)
    unmount()
    render(<WidgetAppearanceSettings canManage={false} customizationAvailable initialAppearance={NONE} />)
    expect(radio('bottom left').disabled).toBe(true)
  })
})

describe('the preview on each side', () => {
  const BASE = { orgName: 'Acme', title: '', welcome: '', starterQuestions: [], brandColor: null, logoUrl: null, followUps: false, sourceLinks: false }

  it('sits on the chosen side with the bubble in that corner', () => {
    const { unmount } = render(<WidgetPreview {...BASE} bubbleSide="left" locked={false} />)
    expect(screen.getByTestId('widget-preview-panel').className).toContain('mr-auto')
    expect(screen.getByTestId('widget-preview-bubble').className).toContain('justify-start')
    unmount()
    render(<WidgetPreview {...BASE} bubbleSide="right" locked={false} />)
    expect(screen.getByTestId('widget-preview-panel').className).toContain('ml-auto')
    expect(screen.getByTestId('widget-preview-bubble').className).toContain('justify-end')
  })

  it('draws the bubble in the brand color when one is set', () => {
    render(<WidgetPreview {...BASE} brandColor="#ffd60a" bubbleSide="left" locked={false} />)
    const dot = screen.getByTestId('widget-preview-bubble').firstElementChild as HTMLElement
    expect(dot.style.backgroundColor).toMatch(/#ffd60a|rgb\(255, 214, 10\)/)
  })

  it('stays on the right on a plan without customization, like the live widget', () => {
    render(<WidgetPreview {...BASE} bubbleSide="left" locked />)
    expect(screen.getByTestId('widget-preview-panel').getAttribute('data-bubble-side')).toBe('right')
    expect(screen.getByTestId('widget-preview-bubble').getAttribute('data-bubble-side')).toBe('right')
  })
})
