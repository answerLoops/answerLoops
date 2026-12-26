// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import IntegrationsPage from '@/app/(dashboard)/integrations/page'
import { useSearchParams } from 'next/navigation'

vi.mock('@/lib/actions/kb-auto-sync', () => ({ setAutoSyncIntervalAction: vi.fn(async () => null) }))
vi.mock('next/navigation', () => ({
  useSearchParams: vi.fn(),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}))

// Full mock: the real module pulls in next-auth, which this runner cannot load.
vi.mock('@/lib/actions/integrations', () => ({
  saveDiscordIntegrationAction: vi.fn(),
  deleteDiscordIntegrationAction: vi.fn(),
  saveDiscordGuildChannelsAction: vi.fn(),
  removeDiscordGuildAction: vi.fn(),
  updateDiscordAutoDeflectAction: vi.fn(),
  saveSlackChannelsAction: vi.fn(),
  deleteSlackIntegrationAction: vi.fn(),
  saveTelegramIntegrationAction: vi.fn(),
  deleteTelegramIntegrationAction: vi.fn(),
  saveEmailIntegrationAction: vi.fn(),
  deleteEmailIntegrationAction: vi.fn(),
  generateGoogleChatConnectCodeAction: vi.fn(),
  saveGoogleChatSettingsAction: vi.fn(),
  deleteGoogleChatIntegrationAction: vi.fn(),
  getCurrentDeploymentMode: vi.fn(async () => 'cloud'),
  disconnectOauthAction: vi.fn(),
  sendTestEmailAction: vi.fn(),
  startEmailDomainVerificationAction: vi.fn(),
  checkEmailDomainVerificationAction: vi.fn(),
  removeEmailDomainAction: vi.fn(),
}))
vi.mock('@/lib/actions/api-keys', () => ({
  createApiKeyAction: vi.fn(),
  revokeApiKeyAction: vi.fn(),
}))
vi.mock('@/lib/actions/sla', () => ({ updateSLAAction: vi.fn() }))
vi.mock('@/lib/actions/notion', () => ({ saveNotionConnectionAction: vi.fn(), deleteNotionConnectionAction: vi.fn() }))
vi.mock('@/lib/actions/invitations', () => ({
  sendInviteAction: vi.fn(),
  revokeInviteAction: vi.fn(),
  removeMemberAction: vi.fn(),
  transferOwnershipAction: vi.fn(),
}))
vi.mock('@/lib/actions/widget', () => ({
  getWidgetTokenAction: vi.fn(),
  regenerateWidgetTokenAction: vi.fn(),
  saveWidgetOriginsAction: vi.fn(),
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

function mockFetchByUrl(responses: Record<string, unknown>) {
  return vi.fn((url: string) => {
    const match = Object.keys(responses).find((key) => url.startsWith(key))
    if (match) return Promise.resolve({ ok: true, json: async () => responses[match] })
    return Promise.resolve({ ok: true, json: async () => null })
  })
}

function showOverview() {
  vi.mocked(useSearchParams).mockReturnValue(new URLSearchParams('') as unknown as ReturnType<typeof useSearchParams>)
}

const emailRow = {
  id: 1,
  platform: 'email',
  channel_ids: [],
  escalation_role_id: null,
  confidence_threshold: 0.8,
  auto_deflect_enabled: 0,
  enabled: 1,
  team_id: null,
}

function emailCardStatus() {
  const card = screen.getByText('Email').closest('li, div[class*="rounded"]') as HTMLElement
  return card
}

describe('Integrations overview: Email status', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    showOverview()
  })

  it('does not call Email connected when the channel is on but no mailbox or domain is set up', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchByUrl({ '/api/integrations': [emailRow], '/api/email-domain': null, '/api/email-oauth': null })
    )
    render(<IntegrationsPage />)

    // Both lookups have to finish before the card may claim anything.
    await waitFor(() => expect(fetch).toHaveBeenCalledWith('/api/email-oauth'))
    await waitFor(() => {
      expect(within(emailCardStatus()).getByText('Not connected')).toBeTruthy()
    })
    expect(within(emailCardStatus()).queryByText('Connected')).toBeNull()
    expect(within(emailCardStatus()).getByLabelText(/^connect email/i)).toBeTruthy()
  })

  it('does not show Email connected with only a mailbox, because a mailbox cannot receive customer email', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchByUrl({
        '/api/integrations': [emailRow],
        '/api/email-domain': null,
        '/api/email-oauth': { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'connected' },
      })
    )
    render(<IntegrationsPage />)

    await waitFor(() => expect(within(emailCardStatus()).getByLabelText(/^connect email/i)).toBeTruthy())
    expect(within(emailCardStatus()).queryByText('Connected')).toBeNull()
  })

  it('shows Email connected when the domain is verified', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchByUrl({ '/api/integrations': [emailRow], '/api/email-domain': { status: 'verified' }, '/api/email-oauth': null })
    )
    render(<IntegrationsPage />)

    await waitFor(() => expect(within(emailCardStatus()).getByText('Connected')).toBeTruthy())
  })

  it('does not call Email connected when the mailbox connection was revoked', async () => {
    vi.stubGlobal(
      'fetch',
      mockFetchByUrl({
        '/api/integrations': [emailRow],
        '/api/email-oauth': { id: 1, mailbox_address: 'support@gmail.com', provider: 'gmail', status: 'disconnected' },
      })
    )
    render(<IntegrationsPage />)

    await waitFor(() => expect(within(emailCardStatus()).getByText('Not connected')).toBeTruthy())
  })

  it('shows Not connected with no email row at all', async () => {
    vi.stubGlobal('fetch', mockFetchByUrl({ '/api/integrations': [] }))
    render(<IntegrationsPage />)

    await waitFor(() => expect(within(emailCardStatus()).getByText('Not connected')).toBeTruthy())
  })
})
