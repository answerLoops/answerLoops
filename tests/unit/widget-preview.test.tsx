// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DEFAULT_WIDGET_BRAND_TOKENS, WidgetPreview, type WidgetPreviewProps } from '@/components/settings/widget-preview'
import fs from 'node:fs'
import path from 'node:path'

/**
 * The live preview on the Widget appearance page (#350): it draws the widget's
 * own parts from the values on the page, updates with every change before
 * anything is saved, shows the answerLoops look on a plan without
 * customization, and is a picture only (inert, never talks to the chat).
 */

const h = vi.hoisted(() => ({
  saveWidgetAppearanceAction: vi.fn(),
  resetWidgetAppearanceAction: vi.fn(),
}))
vi.mock('@/lib/actions/widget', () => ({
  saveWidgetAppearanceAction: h.saveWidgetAppearanceAction,
  resetWidgetAppearanceAction: h.resetWidgetAppearanceAction,
}))
vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })))

const BASE: WidgetPreviewProps = {
  orgName: 'Acme',
  title: '',
  welcome: '',
  starterQuestions: [],
  brandColor: null,
  logoUrl: null,
  followUps: true,
  sourceLinks: false,
  locked: false,
}

const panel = () => screen.getByTestId('widget-preview-panel')
const conversation = async () => userEvent.click(screen.getByRole('button', { name: 'Conversation' }))

beforeEach(() => vi.clearAllMocks())

describe('WidgetPreview', () => {
  it('draws the widget’s own header and welcome card, with the defaults when nothing is set', () => {
    render(<WidgetPreview {...BASE} />)
    expect(within(panel()).getByText('Acme Support')).toBeTruthy()
    expect(within(panel()).getByTestId('welcome-card').textContent).toContain('Hi! How can I help you today?')
    expect(within(panel()).getByTestId('header-avatar')).toBeTruthy()
    expect(within(panel()).queryByTestId('starter-questions')).toBeNull()
  })

  it('shows the title, welcome message and starter questions given', () => {
    render(<WidgetPreview {...BASE} title="  Acme Help " welcome="Ask us anything" starterQuestions={['How does it work?', 'What does it cost?']} />)
    expect(within(panel()).getByText('Acme Help')).toBeTruthy()
    expect(within(panel()).getByText('Ask us anything')).toBeTruthy()
    const starters = within(panel()).getByTestId('starter-questions')
    expect(within(starters).getAllByRole('button').map((b) => b.textContent)).toEqual(['How does it work?', 'What does it cost?'])
  })

  it('takes the brand color through the same tokens as the live widget', () => {
    const { rerender } = render(<WidgetPreview {...BASE} />)
    expect(panel().getAttribute('data-brand-colored')).toBeNull()
    // Without a brand color, the answerLoops blue a visitor sees, never the dashboard's own theme.
    expect(panel().style.getPropertyValue('--brand-600')).toBe('#2563eb')
    expect(panel().style.getPropertyValue('--brand-on')).toBe('#ffffff')
    rerender(<WidgetPreview {...BASE} brandColor="#0f7f93" />)
    expect(panel().getAttribute('data-brand-colored')).toBe('true')
    expect(panel().style.getPropertyValue('--brand-600')).toBe('#0f7f93')
  })

  it('shows the workspace logo in the header and the welcome card', () => {
    render(<WidgetPreview {...BASE} logoUrl="/api/widget/logo/tok?v=abc" />)
    expect(within(panel()).getByTestId('header-avatar-logo').getAttribute('src')).toBe('/api/widget/logo/tok?v=abc')
    expect(within(panel()).getByTestId('welcome-card').querySelector('img')?.getAttribute('src')).toBe('/api/widget/logo/tok?v=abc')
  })

  it('shows a sample conversation with an answer card, and follow-ups and source links only when switched on', async () => {
    const { rerender } = render(<WidgetPreview {...BASE} followUps={false} sourceLinks={false} />)
    await conversation()
    const convo = within(panel()).getByTestId('widget-preview-conversation')
    expect(within(convo).getByText('How do I add the chat to my website?')).toBeTruthy()
    expect(within(convo).getByRole('region', { name: 'Add the chat to your site' })).toBeTruthy()
    expect(within(convo).queryByTestId('follow-ups')).toBeNull()
    expect(within(convo).queryByRole('navigation', { name: 'Sources' })).toBeNull()

    rerender(<WidgetPreview {...BASE} followUps sourceLinks />)
    const after = within(panel()).getByTestId('widget-preview-conversation')
    expect(within(after).getByTestId('follow-ups')).toBeTruthy()
    expect(within(after).getByRole('navigation', { name: 'Sources' })).toBeTruthy()
  })

  it('switches between the welcome and the conversation, and says which is showing', async () => {
    render(<WidgetPreview {...BASE} />)
    expect(screen.getByRole('button', { name: 'Welcome' }).getAttribute('aria-pressed')).toBe('true')
    await conversation()
    expect(screen.getByRole('button', { name: 'Conversation' }).getAttribute('aria-pressed')).toBe('true')
    expect(within(panel()).queryByTestId('welcome-card')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Welcome' }))
    expect(within(panel()).getByTestId('welcome-card')).toBeTruthy()
  })

  it('on a plan without customization, shows the answerLoops look and branding whatever the fields hold', async () => {
    const custom = { title: 'Acme Help', welcome: 'Hello', starterQuestions: ['Q1'], brandColor: '#0f7f93', logoUrl: '/logo-x.png', followUps: true, sourceLinks: true }
    render(<WidgetPreview {...BASE} {...custom} locked />)
    expect(within(panel()).getByText('Acme Support')).toBeTruthy()
    expect(within(panel()).queryByText('Acme Help')).toBeNull()
    expect(within(panel()).queryByTestId('starter-questions')).toBeNull()
    expect(panel().getAttribute('data-brand-colored')).toBeNull()
    expect(panel().style.getPropertyValue('--brand-600')).toBe('#2563eb')
    expect(within(panel()).getByText('Powered by answerLoops')).toBeTruthy()
    await conversation()
    expect(within(panel()).queryByTestId('follow-ups')).toBeNull()
    expect(within(panel()).queryByRole('navigation', { name: 'Sources' })).toBeNull()
  })

  it('hides the branding line on a plan with customization', () => {
    render(<WidgetPreview {...BASE} />)
    expect(within(panel()).queryByText('Powered by answerLoops')).toBeNull()
  })

  it('is a picture only: inert, so nothing in it can be clicked or focused', () => {
    render(<WidgetPreview {...BASE} starterQuestions={['How does it work?']} />)
    expect(panel().hasAttribute('inert')).toBe(true)
  })
})

describe('the default colors', () => {
  it('match the fallbacks a widget without a brand color uses (app/globals.css)', () => {
    const css = fs.readFileSync(path.join(process.cwd(), 'app/globals.css'), 'utf-8')
    const fallbacks = Object.fromEntries([...css.matchAll(/--color-(brand-[a-z0-9]+):\s*var\(--(brand-[a-z0-9]+),\s*(#[0-9a-f]{6})\)/g)].map((m) => [`--${m[2]}`, m[3]]))
    for (const [name, value] of Object.entries(fallbacks)) expect(DEFAULT_WIDGET_BRAND_TOKENS[name], name).toBe(value)
    expect(Object.keys(fallbacks).length).toBeGreaterThanOrEqual(13)
    // The text on a brand-colored background: white, the fallback in globals.css.
    expect(css).toMatch(/color: var\(--brand-on, #ffffff\)/)
    expect(DEFAULT_WIDGET_BRAND_TOKENS['--brand-on']).toBe('#ffffff')
  })
})

describe('the preview on the Widget appearance page', () => {
  const NONE = { title: null, welcome: null, brandColor: null, starterQuestions: [] as string[], starterEnabled: true, followUpsEnabled: true, sourceLinksEnabled: false, windowSize: 'small' as const, bubbleSide: 'right' as const }

  async function renderForm(overrides: Record<string, unknown> = {}) {
    const { WidgetAppearanceSettings } = await import('@/components/settings/widget-appearance')
    return render(<WidgetAppearanceSettings canManage customizationAvailable initialAppearance={NONE} orgName="Acme" {...overrides} />)
  }

  it('updates with each change before anything is saved, and saving is never triggered by it', async () => {
    await renderForm()
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('Chat title'), 'Acme Help')
    expect(within(panel()).getByText('Acme Help')).toBeTruthy()
    await user.type(screen.getByLabelText('Welcome message'), 'Hello there')
    expect(within(panel()).getByText('Hello there')).toBeTruthy()
    await user.type(screen.getByLabelText('Starter questions'), 'How does it work?')
    expect(within(within(panel()).getByTestId('starter-questions')).getByText('How does it work?')).toBeTruthy()
    const color = screen.getByLabelText('Brand color')
    await user.clear(color)
    await user.type(color, '#0f7f93')
    expect(panel().style.getPropertyValue('--brand-600')).toBe('#0f7f93')
    expect(h.saveWidgetAppearanceAction).not.toHaveBeenCalled()
  })

  it('follows the starter questions, follow-ups and source links switches', async () => {
    await renderForm({ initialAppearance: { ...NONE, starterQuestions: ['How does it work?'] } })
    const user = userEvent.setup()
    expect(within(panel()).getByTestId('starter-questions')).toBeTruthy()
    await user.click(screen.getByRole('switch', { name: /show starter questions/i }))
    expect(within(panel()).queryByTestId('starter-questions')).toBeNull()

    await conversation()
    expect(within(panel()).getByTestId('follow-ups')).toBeTruthy()
    await user.click(screen.getByRole('switch', { name: /suggest follow-up questions/i }))
    expect(within(panel()).queryByTestId('follow-ups')).toBeNull()
    expect(within(panel()).queryByRole('navigation', { name: 'Sources' })).toBeNull()
    await user.click(screen.getByRole('switch', { name: /show source links under answers/i }))
    expect(within(panel()).getByRole('navigation', { name: 'Sources' })).toBeTruthy()
    expect(h.saveWidgetAppearanceAction).not.toHaveBeenCalled()
  })

  it('shows the answerLoops look on a plan without customization', async () => {
    await renderForm({ customizationAvailable: false, initialAppearance: { ...NONE, title: 'Acme Help' } })
    expect(within(panel()).getByText('Acme Support')).toBeTruthy()
    expect(within(panel()).getByText('Powered by answerLoops')).toBeTruthy()
  })
})
