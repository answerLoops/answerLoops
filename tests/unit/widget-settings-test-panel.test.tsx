// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { WidgetSection } from '@/components/settings/widget'

/**
 * How WidgetSection wires up the "Test your chat" panel. The panel itself is
 * covered in widget-test-panel.test.tsx; mock setup mirrors
 * widget-settings-public-name.test.tsx.
 */

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}))

const h = vi.hoisted(() => ({
  getWidgetTokenAction: vi.fn(),
  regenerateWidgetTokenAction: vi.fn(),
}))

vi.mock('@/lib/actions/widget', () => ({
  getWidgetTokenAction: h.getWidgetTokenAction,
  regenerateWidgetTokenAction: h.regenerateWidgetTokenAction,
  saveWidgetOriginsAction: vi.fn(),
  saveWidgetLeadCaptureModeAction: vi.fn(),
  saveWidgetSlugAction: vi.fn(),
}))
vi.mock('@/components/billing/widget-branding-upsell', () => ({ WidgetBrandingUpsell: () => null }))

const TOKEN = 'a'.repeat(48)
const NEW_TOKEN = 'b'.repeat(48)
const baseToken = {
  token: TOKEN,
  expiresAt: '2099-01-01T00:00:00.000Z',
  allowedOrigins: '',
  canManage: true,
  leadCaptureMode: 'on-failure',
  hasKnowledge: true,
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(cleanup)

async function renderWidgetSection() {
  render(<WidgetSection />)
  await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull())
}

const frame = () => screen.queryByTitle('Test your chat')

describe('WidgetSection: test your chat', () => {
  it('frames the test chat for the loaded token when there are published articles', async () => {
    h.getWidgetTokenAction.mockResolvedValue(baseToken)
    await renderWidgetSection()
    expect(frame()?.getAttribute('src')).toBe(`/widget/${TOKEN}?test=1`)
  })

  it('uses the token, not the public name, for the test chat', async () => {
    h.getWidgetTokenAction.mockResolvedValue({ ...baseToken, slug: 'acme-support' })
    await renderWidgetSection()
    expect(frame()?.getAttribute('src')).toBe(`/widget/${TOKEN}?test=1`)
  })

  it.each([false, undefined])('offers the Knowledge Base instead of a chat when hasKnowledge is %s', async (hasKnowledge) => {
    h.getWidgetTokenAction.mockResolvedValue({ ...baseToken, hasKnowledge })
    await renderWidgetSection()
    expect(frame()).toBeNull()
    expect(screen.getByRole('link', { name: 'Add one in the Knowledge Base' }).getAttribute('href')).toBe('/kb')
  })

  it('is offered to a member who cannot manage the widget', async () => {
    h.getWidgetTokenAction.mockResolvedValue({ ...baseToken, canManage: false })
    await renderWidgetSection()
    expect(frame()).toBeTruthy()
  })

  it('is not shown when the token could not be loaded', async () => {
    h.getWidgetTokenAction.mockResolvedValue({ error: 'nope' })
    await renderWidgetSection()
    expect(screen.queryByRole('heading', { name: 'Test your chat' })).toBeNull()
    expect(frame()).toBeNull()
  })

  it('moves the test chat to the new token after a regenerate', async () => {
    h.getWidgetTokenAction.mockResolvedValue(baseToken)
    h.regenerateWidgetTokenAction.mockResolvedValue({ token: NEW_TOKEN, expiresAt: baseToken.expiresAt })
    await renderWidgetSection()
    const user = userEvent.setup()
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Regenerate token' }))
    })
    await act(async () => {
      await user.click(screen.getByRole('button', { name: 'Confirm rotate' }))
    })
    await waitFor(() => expect(frame()?.getAttribute('src')).toBe(`/widget/${NEW_TOKEN}?test=1`))
  })

  it('no longer has the separate "Preview chat" link', async () => {
    h.getWidgetTokenAction.mockResolvedValue(baseToken)
    await renderWidgetSection()
    expect(screen.queryByRole('link', { name: /preview chat/i })).toBeNull()
    const hrefs = screen.queryAllByRole('link').map((a) => a.getAttribute('href'))
    expect(hrefs).not.toContain(`/widget/${TOKEN}`)
  })
})
