// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EmailIntegrationCard } from '@/components/settings/email'
import { disconnectOauthAction, sendTestEmailAction } from '@/lib/actions/integrations'

const { routerRefresh, mockSearchParams } = vi.hoisted(() => ({
  routerRefresh: vi.fn(),
  mockSearchParams: new URLSearchParams(),
}))

vi.mock('next/navigation', () => ({
  useSearchParams: () => mockSearchParams,
  useRouter: () => ({ replace: vi.fn(), refresh: routerRefresh }),
}))

vi.mock('@/lib/actions/api-keys', () => ({
  createApiKeyAction: vi.fn(),
  revokeApiKeyAction: vi.fn(),
}))
vi.mock('@/lib/actions/sla', () => ({ updateSLAAction: vi.fn() }))
vi.mock('@/lib/actions/notion', () => ({ saveNotionConnectionAction: vi.fn(), deleteNotionConnectionAction: vi.fn() }))
vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(),
  deleteDiscordIntegrationAction: vi.fn(),
  saveDiscordGuildChannelsAction: vi.fn(),
  removeDiscordGuildAction: vi.fn(),
  saveSlackChannelsAction: vi.fn(),
  deleteSlackIntegrationAction: vi.fn(),
  saveTelegramIntegrationAction: vi.fn(),
  deleteTelegramIntegrationAction: vi.fn(),
  saveEmailIntegrationAction: vi.fn(),
  deleteEmailIntegrationAction: vi.fn(),
  startEmailDomainVerificationAction: vi.fn(),
  checkEmailDomainVerificationAction: vi.fn(),
  removeEmailDomainAction: vi.fn(),
  disconnectOauthAction: vi.fn(),
  sendTestEmailAction: vi.fn(),
  generateGoogleChatConnectCodeAction: vi.fn(),
  saveGoogleChatSettingsAction: vi.fn(),
  deleteGoogleChatIntegrationAction: vi.fn(),
  getCurrentDeploymentMode: vi.fn(async () => 'cloud'),
}))
vi.mock('@/lib/actions/invitations', () => ({
  sendInviteAction: vi.fn(),
  revokeInviteAction: vi.fn(),
  removeMemberAction: vi.fn(),
  transferOwnershipAction: vi.fn(),
}))
vi.mock('@/lib/actions/widget', () => ({
  getWidgetTokenAction: vi.fn(),
  regenerateWidgetTokenAction: vi.fn(),
}))
vi.mock('@/lib/actions/ai-config', () => ({
  saveAIConfigAction: vi.fn(),
  clearAIConfigAction: vi.fn(),
}))
vi.mock('@/lib/actions/roi', () => ({ saveROIConfigAction: vi.fn() }))
vi.mock('@/lib/actions/account', () => ({
  deleteAccountAction: vi.fn(),
  getCurrentOrgName: vi.fn(async () => null),
}))

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

function connectedIntegration() {
  return {
    id: 1,
    platform: 'email',
    bot_token: null,
    channel_ids: [],
    escalation_role_id: null,
    confidence_threshold: 0.8,
    auto_deflect_enabled: 0,
    enabled: 1,
    email_send_method: 'oauth',
  }
}

function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body }
}

function mockRoutes(opts: { emailDomain?: unknown; oauth?: unknown } = {}) {
  mockFetch.mockImplementation((url: string) => {
    if (url === '/api/email-domain') return Promise.resolve(jsonResponse(opts.emailDomain ? [opts.emailDomain] : []))
    if (url === '/api/email-oauth') return Promise.resolve(jsonResponse(opts.oauth ?? null))
    return Promise.resolve(jsonResponse([connectedIntegration()]))
  })
}

describe('EmailIntegrationCard: OAuth mailbox connection (Gmail + Outlook)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams.forEach((_v, k) => mockSearchParams.delete(k))
  })

  it('shows a retry instead of loading forever when the settings request fails, and recovers on retry', async () => {
    let calls = 0
    mockFetch.mockImplementation((url: string) => {
      if (url === '/api/integrations') {
        calls += 1
        if (calls === 1) return Promise.resolve({ ok: false, status: 401, json: async () => { throw new Error('not json') } })
        return Promise.resolve(jsonResponse([connectedIntegration()]))
      }
      if (url === '/api/email-oauth') return Promise.resolve(jsonResponse({ id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' }))
      return Promise.resolve(jsonResponse(null))
    })
    const user = userEvent.setup()
    render(<EmailIntegrationCard />)

    expect(await screen.findByText(/couldn.t load your email settings/i)).toBeTruthy()
    expect(screen.queryByText('Loading…')).toBeNull()

    await user.click(screen.getByRole('button', { name: /try again/i }))
    await waitFor(() => expect(screen.getByText('support@gmail.com')).toBeTruthy())
  })

  it('offers both Connect Gmail and Connect Outlook when no connection exists yet', async () => {
    mockRoutes()
    render(<EmailIntegrationCard />)
    // Step 2 of the setup is on screen from the start, next to the domain.
    await waitFor(() => expect(screen.getByRole('button', { name: /connect gmail/i })).toBeTruthy())
    expect(screen.getByRole('button', { name: /connect outlook/i })).toBeTruthy()

    const gmailLink = screen.getByRole('button', { name: /connect gmail/i }).closest('a')
    expect(gmailLink?.getAttribute('href')).toBe('/api/email/gmail/install')
    const outlookLink = screen.getByRole('button', { name: /connect outlook/i }).closest('a')
    expect(outlookLink?.getAttribute('href')).toBe('/api/email/outlook/install')
  })

  it('shows the connected Gmail mailbox address and a Disconnect button', async () => {
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('support@gmail.com')).toBeTruthy())
    expect(screen.getByText('Gmail mailbox')).toBeTruthy()
    expect(screen.getAllByRole('button', { name: /disconnect/i }).length).toBeGreaterThan(0)
  })

  it('shows the connected Outlook mailbox address', async () => {
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@outlook.com', provider: 'outlook', status: 'connected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('support@outlook.com')).toBeTruthy())
    expect(screen.getByText('Outlook mailbox')).toBeTruthy()
  })

  it('disconnects and returns to the not-connected state, offering both providers again', async () => {
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' } })
    vi.mocked(disconnectOauthAction).mockResolvedValue(null)

    const user = userEvent.setup()
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('support@gmail.com')).toBeTruthy())
    const oauthSection = screen.getByText('support@gmail.com').closest('div.space-y-2')
    const disconnectButton = Array.from(oauthSection?.querySelectorAll('button') ?? []).find((b) => b.textContent === 'Disconnect')
    expect(disconnectButton).toBeTruthy()
    await user.click(disconnectButton!)

    await waitFor(() => expect(disconnectOauthAction).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByRole('button', { name: /connect outlook/i })).toBeTruthy())
  })

  it('keeps reading Connected while a verified domain still receives mail after the mailbox is disconnected', async () => {
    const verified = { id: 1, domain: 'help.acme.com', status: 'verified' }
    const mailbox = { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' }
    mockRoutes({ oauth: mailbox, emailDomain: verified })
    vi.mocked(disconnectOauthAction).mockImplementation(async () => {
      // The server has now deleted the connection: later reads see none.
      mockRoutes({ emailDomain: verified })
      return null
    })

    const user = userEvent.setup()
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('support@gmail.com')).toBeTruthy())
    expect(screen.getByText('Active')).toBeTruthy()

    const oauthSection = screen.getByText('support@gmail.com').closest('div.space-y-2')
    const disconnectButton = Array.from(oauthSection?.querySelectorAll('button') ?? []).find((b) => b.textContent === 'Disconnect')
    await user.click(disconnectButton!)

    await waitFor(() => expect(screen.getByRole('button', { name: /connect gmail/i })).toBeTruthy())
    expect(screen.getByText('Active')).toBeTruthy()
    expect(screen.getByText('Connected')).toBeTruthy()
  })

  it('goes back to Needs setup once the only thing set up, a mailbox, is disconnected', async () => {
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' } })
    vi.mocked(disconnectOauthAction).mockImplementation(async () => {
      mockRoutes()
      return null
    })

    const user = userEvent.setup()
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('support@gmail.com')).toBeTruthy())
    expect(screen.getByText('Sending only, no inbound mail yet')).toBeTruthy()

    const oauthSection = screen.getByText('support@gmail.com').closest('div.space-y-2')
    const disconnectButton = Array.from(oauthSection?.querySelectorAll('button') ?? []).find((b) => b.textContent === 'Disconnect')
    await user.click(disconnectButton!)

    await waitFor(() => expect(screen.getByText('Setup incomplete')).toBeTruthy())
    expect(screen.getByText('Needs setup')).toBeTruthy()
    expect(screen.queryByText('Active')).toBeNull()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('shows a distinct reconnect state, with the right provider link, when the connection was revoked', async () => {
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@outlook.com', provider: 'outlook', status: 'disconnected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText(/connection.*lost/i)).toBeTruthy())
    const reconnectButton = screen.getByRole('button', { name: /reconnect outlook/i })
    expect(reconnectButton).toBeTruthy()
    expect(reconnectButton.closest('a')?.getAttribute('href')).toBe('/api/email/outlook/install')
  })

  it('surfaces a toast when the Outlook OAuth callback redirects back with outlook_connected=1', async () => {
    mockSearchParams.set('outlook_connected', '1')
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@outlook.com', provider: 'outlook', status: 'connected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Outlook connected')).toBeTruthy())
  })

  it('surfaces a toast when the Gmail OAuth callback redirects back with gmail_connected=1', async () => {
    mockSearchParams.set('gmail_connected', '1')
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Gmail connected')).toBeTruthy())
  })
  it('explains in plain words why a Gmail connect failed instead of showing the raw code', async () => {
    mockSearchParams.set('gmail_error', 'missing_send_permission')
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'disconnected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText(/permission to send email was not ticked/i)).toBeTruthy())
    expect(screen.queryByText(/missing_send_permission/)).toBeNull()
  })

  it('falls back to a generic line for an error code it does not know', async () => {
    mockSearchParams.set('outlook_error', 'some_new_code')
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@outlook.com', provider: 'outlook', status: 'disconnected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText(/Outlook connect failed\. The connection could not be completed/)).toBeTruthy())
  })

  it('names the connected provider in the status line', async () => {
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@outlook.com', provider: 'outlook', status: 'connected' } })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Outlook is connected')).toBeTruthy())
  })
  it('sends a test email from the connected mailbox and says where it went', async () => {
    vi.mocked(sendTestEmailAction).mockResolvedValue({ sentTo: 'support@gmail.com' })
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' } })
    render(<EmailIntegrationCard />)

    const button = await screen.findByRole('button', { name: 'Send test email' })
    fireEvent.click(button)

    await waitFor(() => expect(sendTestEmailAction).toHaveBeenCalled())
    await waitFor(() => expect(screen.getByText(/Test email sent to/)).toBeTruthy())
  })

  it('shows why a test email could not be sent', async () => {
    vi.mocked(sendTestEmailAction).mockResolvedValue({ error: 'Gmail did not accept the test email. Reconnect the mailbox and try again.' })
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' } })
    render(<EmailIntegrationCard />)

    fireEvent.click(await screen.findByRole('button', { name: 'Send test email' }))

    await waitFor(() => expect(screen.getByText(/did not accept the test email/)).toBeTruthy())
  })

  it('does not offer a test email when the connection was lost', async () => {
    mockRoutes({ oauth: { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'disconnected' } })
    render(<EmailIntegrationCard />)

    await screen.findByText(/was\s+lost/)
    expect(screen.queryByRole('button', { name: 'Send test email' })).toBeNull()
  })
})
