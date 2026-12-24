// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Chat window sizes (#352): small, medium and large, chosen on the Widget
 * appearance page (Pro and above), small by default and for Standard, stored
 * as NULL for small, matching the sizes the embed script draws, and shown at
 * the chosen size in the live preview.
 */

const h = vi.hoisted(() => ({ saveWidgetAppearanceAction: vi.fn(), resetWidgetAppearanceAction: vi.fn() }))
vi.mock('@/lib/actions/widget', () => ({
  saveWidgetAppearanceAction: h.saveWidgetAppearanceAction,
  resetWidgetAppearanceAction: h.resetWidgetAppearanceAction,
}))
vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))

import {
  EMPTY_WIDGET_APPEARANCE,
  WIDGET_WINDOW_PIXELS,
  WIDGET_WINDOW_SIZES,
  readWidgetAppearance,
  readWindowSize,
  serializeWindowSize,
} from '@/lib/widget/appearance'
import { WidgetAppearanceSettings } from '@/components/settings/widget-appearance'
import { WidgetPreview } from '@/components/settings/widget-preview'

const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8')
const NONE = { ...EMPTY_WIDGET_APPEARANCE }

beforeEach(() => vi.clearAllMocks())

describe('the window size setting', () => {
  it('is small unless a known size is chosen, and is stored as NULL for small', () => {
    expect(readWindowSize('medium')).toBe('medium')
    expect(readWindowSize(' LARGE ')).toBe('large')
    for (const raw of [null, undefined, '', 'huge', 'small', 3]) expect(readWindowSize(raw), String(raw)).toBe('small')
    expect(serializeWindowSize('small')).toBeNull()
    expect(serializeWindowSize('medium')).toBe('medium')
    expect(serializeWindowSize('large')).toBe('large')
    expect(readWidgetAppearance({}).windowSize).toBe('small')
    expect(readWidgetAppearance({ windowSize: 'large' }).windowSize).toBe('large')
  })

  it('uses the same pixel sizes as the embed script, smallest first', () => {
    const script = read('public/widget.js')
    const match = /var SIZES = \{ small: \[(\d+), (\d+)\], medium: \[(\d+), (\d+)\], large: \[(\d+), (\d+)\] \};/.exec(script)
    expect(match).not.toBeNull()
    const [, sw, sh, mw, mh, lw, lh] = match!.map(Number)
    expect(WIDGET_WINDOW_PIXELS).toEqual({
      small: { width: sw, height: sh },
      medium: { width: mw, height: mh },
      large: { width: lw, height: lh },
    })
    expect(WIDGET_WINDOW_SIZES).toEqual(['small', 'medium', 'large'])
  })
})

describe('migration 0094 and its wiring', () => {
  it('adds one nullable text column, so every existing widget stays small', () => {
    const sql = read('drizzle/0094_widget_window_size.sql')
    expect(sql).toMatch(/ALTER TABLE orgs ADD COLUMN IF NOT EXISTS widget_window_size TEXT;/)
    expect(sql).not.toMatch(/NOT NULL|DEFAULT/)
    expect(fs.readdirSync(path.join(process.cwd(), 'drizzle')).filter((f) => f.startsWith('0094_'))).toEqual(['0094_widget_window_size.sql'])
  })

  it('is declared, read, written, saved, reset and served to the embed script', () => {
    expect(read('lib/db/schema.ts')).toContain("widgetWindowSize: text('widget_window_size')")
    const queries = read('lib/db/queries/widgets.ts')
    expect(queries).toContain('widget_window_size: orgs.widgetWindowSize')
    expect(queries).toContain('windowSize: orgs.widgetWindowSize')
    expect(queries).toContain('serializeWindowSize(')
    const actions = read('lib/actions/widget.ts')
    expect(actions).toContain("readWindowSize(formData.get('windowSize'))")
    expect(actions).toContain("windowSize: 'small', bubbleSide: 'right'")
    expect(read('app/api/widget/config/route.ts')).toContain('windowSize: org.widget_appearance.windowSize')
  })
})

describe('the size control on the Widget appearance page', () => {
  const radio = (name: string) => screen.getByRole('radio', { name: new RegExp(`^${name}`, 'i') }) as HTMLInputElement

  it('offers the three sizes with their dimensions, small selected by default', () => {
    render(<WidgetAppearanceSettings canManage customizationAvailable initialAppearance={NONE} />)
    expect(radio('small').checked).toBe(true)
    expect(radio('medium').checked).toBe(false)
    expect(screen.getByText('440 × 680')).toBeTruthy()
    // Read as words by screen readers, with the help text.
    expect(radio('medium').closest('label')!.textContent).toContain('440 by 680 pixels')
    expect(radio('medium').getAttribute('aria-describedby')).toBe('widget-window-size-help')
    expect(document.getElementById('widget-window-size-help')!.textContent).toMatch(/shrinks to fit/)
    expect(screen.getByText(/shrinks to fit the visitor.s screen/)).toBeTruthy()
  })

  it('sends the chosen size with Save and shows it in the preview straight away', async () => {
    h.saveWidgetAppearanceAction.mockResolvedValue({ appearance: { ...NONE, windowSize: 'large' } })
    render(<WidgetAppearanceSettings canManage customizationAvailable initialAppearance={NONE} />)
    const user = userEvent.setup()
    await user.click(radio('large'))
    expect(screen.getByTestId('widget-preview-panel').getAttribute('data-window-size')).toBe('large')
    // The choice is marked by more than color.
    expect(radio('large').closest('label')!.querySelector('svg')).not.toBeNull()
    expect(radio('small').closest('label')!.querySelector('svg')).toBeNull()
    expect(h.saveWidgetAppearanceAction).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: /save appearance/i }))
    await waitFor(() => expect(h.saveWidgetAppearanceAction).toHaveBeenCalled())
    expect((h.saveWidgetAppearanceAction.mock.calls[0][1] as FormData).get('windowSize')).toBe('large')
  })

  it('counts a larger size as something to reset, and Reset brings back small', async () => {
    h.resetWidgetAppearanceAction.mockResolvedValue({ appearance: NONE })
    render(<WidgetAppearanceSettings canManage customizationAvailable initialAppearance={{ ...NONE, windowSize: 'medium' }} />)
    const reset = screen.getByRole('button', { name: /reset to default/i }) as HTMLButtonElement
    expect(reset.disabled).toBe(false)
    await userEvent.setup().click(reset)
    await waitFor(() => expect(radio('small').checked).toBe(true))
  })

  it('is locked on a plan without customization and for a member', () => {
    const { unmount } = render(<WidgetAppearanceSettings canManage customizationAvailable={false} initialAppearance={NONE} />)
    expect(radio('large').disabled).toBe(true)
    unmount()
    render(<WidgetAppearanceSettings canManage={false} customizationAvailable initialAppearance={NONE} />)
    expect(radio('large').disabled).toBe(true)
  })
})

describe('the preview at each size', () => {
  const BASE = { orgName: 'Acme', title: '', welcome: '', starterQuestions: [], brandColor: null, logoUrl: null, followUps: false, sourceLinks: false }

  it('is drawn at the chosen size, never wider than its column', () => {
    for (const size of WIDGET_WINDOW_SIZES) {
      const { unmount } = render(<WidgetPreview {...BASE} windowSize={size} locked={false} />)
      const panel = screen.getByTestId('widget-preview-panel')
      expect(panel.style.maxWidth).toBe(`${WIDGET_WINDOW_PIXELS[size].width}px`)
      // The window's height, but never most of a phone's screen.
      expect(panel.style.minHeight.replace(/\s/g, '')).toBe(`min(${WIDGET_WINDOW_PIXELS[size].height}px,75svh)`)
      expect(panel.className).toContain('w-full')
      unmount()
    }
  })

  it('is small on a plan without customization, like the live widget', () => {
    render(<WidgetPreview {...BASE} windowSize="large" locked />)
    const panel = screen.getByTestId('widget-preview-panel')
    expect(panel.getAttribute('data-window-size')).toBe('small')
    expect(panel.style.maxWidth).toBe('380px')
    expect(within(panel).getByText('Powered by answerLoops')).toBeTruthy()
  })
})
