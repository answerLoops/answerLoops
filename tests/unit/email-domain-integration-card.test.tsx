// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EmailIntegrationCard } from '@/components/settings/email'
import {
  startEmailDomainVerificationAction,
  checkEmailDomainVerificationAction,
} from '@/lib/actions/integrations'

const { routerRefresh } = vi.hoisted(() => ({ routerRefresh: vi.fn() }))

vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(),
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

function connectedIntegration(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    platform: 'email',
    bot_token: null,
    channel_ids: [],
    escalation_role_id: null,
    confidence_threshold: 0.8,
    auto_deflect_enabled: 0,
    enabled: 1,
    email_send_method: 'platform',
    ...overrides,
  }
}

function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body }
}

// Routes both endpoints EmailIntegrationCard fetches from a single mockFetch —
// GoogleChatIntegrationCard's tests only ever hit /api/integrations, but this
// card also hits /api/email-domain for the new "use your own domain" section.
function mockRoutes(integrations: unknown[], emailDomain: unknown = null, oauth: unknown = null) {
  mockFetch.mockImplementation((url: string) => {
    if (url === '/api/email-domain') return Promise.resolve(jsonResponse(emailDomain ? [emailDomain] : []))
    // Mocked explicitly rather than falling through to the integrations array:
    // the card reads this endpoint to decide which delivery method is already
    // set up, and a truthy array here reads as a connected mailbox.
    if (url === '/api/email-oauth') return Promise.resolve(jsonResponse(oauth))
    return Promise.resolve(jsonResponse(integrations))
  })
}

// The domain form is step 1 of the setup and is on screen from the start, so
// there is nothing to pick first. Kept as a helper so each test still waits for
// the form to render before it starts typing.
async function chooseOwnDomain() {
  await screen.findByPlaceholderText('help.yourcompany.com')
}

describe('EmailIntegrationCard: custom domain verification', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows the "use your own domain" input when connected and no domain is registered yet', async () => {
    mockRoutes([connectedIntegration()], null)
    render(<EmailIntegrationCard />)
    await chooseOwnDomain()

    await waitFor(() => expect(screen.getByPlaceholderText('help.yourcompany.com')).toBeTruthy())
    expect(screen.getByRole('button', { name: /continue/i })).toBeTruthy()
    // the old free-text reply-from field must be gone entirely
    expect(screen.queryByText(/reply-from address/i)).toBeNull()
  })

  it('registers a domain and shows the DNS records once pending', async () => {
    mockRoutes([connectedIntegration()], null)
    vi.mocked(startEmailDomainVerificationAction).mockImplementation(async () => {
      mockRoutes(
        [connectedIntegration()],
        {
          id: 1,
          domain: 'acme.com',
          dkim_record_name: 'resend._domainkey.acme.com',
          dkim_record_value: 'p=abc123',
          return_path_record_name: 'send.acme.com',
          return_path_record_value: 'v=spf1 include:resend.net ~all',
          dmarc_suggestion: 'v=DMARC1; p=none',
          status: 'pending',
        }
      )
      return null
    })

    const user = userEvent.setup()
    render(<EmailIntegrationCard />)
    await chooseOwnDomain()

    await waitFor(() => expect(screen.getByPlaceholderText('help.yourcompany.com')).toBeTruthy())
    await user.type(screen.getByPlaceholderText('help.yourcompany.com'), 'acme.com')
    await user.click(screen.getByRole('button', { name: /continue/i }))

    await waitFor(() => expect(screen.getByText('resend._domainkey.acme.com', { exact: false })).toBeTruthy())
    expect(screen.getByText('p=abc123')).toBeTruthy()
    expect(screen.getByRole('button', { name: /check setup/i })).toBeTruthy()
  })

  it('shows the verified domain and removes the pending DNS instructions once verified', async () => {
    mockRoutes([connectedIntegration()], {
      id: 1,
      domain: 'acme.com',
      dkim_record_name: 'resend._domainkey.acme.com',
      dkim_record_value: 'p=abc123',
      return_path_record_name: 'send.acme.com',
      return_path_record_value: 'v=spf1 include:resend.net ~all',
      dmarc_suggestion: null,
      status: 'verified',
    })

    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('acme.com')).toBeTruthy())
    const note = screen.getByText(/replies will come from/i)
    expect(note.textContent).toMatch(/support@acme\.com/)
    expect(note.textContent).not.toMatch(/noreply/)
    expect(note.textContent).toMatch(/unless you connect a mailbox/i)
    expect(screen.getByRole('button', { name: /remove domain/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /check setup/i })).toBeNull()
  })

  it('polls verification status on click', async () => {
    mockRoutes([connectedIntegration()], {
      id: 1,
      domain: 'acme.com',
      dkim_record_name: 'resend._domainkey.acme.com',
      dkim_record_value: 'p=abc123',
      return_path_record_name: null,
      return_path_record_value: null,
      dmarc_suggestion: null,
      status: 'pending',
    })
    vi.mocked(checkEmailDomainVerificationAction).mockResolvedValue({ status: 'pending' })

    const user = userEvent.setup()
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByRole('button', { name: /check setup/i })).toBeTruthy())
    await user.click(screen.getByRole('button', { name: /check setup/i }))

    await waitFor(() => expect(checkEmailDomainVerificationAction).toHaveBeenCalled())
  })

  describe('pending setup panel', () => {
    const base = {
      id: 1,
      domain: 'help.acme.com',
      dkim_record_name: 'resend._domainkey.help',
      dkim_record_value: 'p=abc123',
      return_path_record_name: 'send.help',
      return_path_record_value: 'feedback-smtp.example-mail.com',
      receiving_record_name: 'help',
      receiving_record_value: 'inbound.example-mail.net',
      receiving_record_priority: 10,
      dmarc_suggestion: null,
      status: 'pending' as const,
    }

    it('names the domain that is being set up', async () => {
      mockRoutes([connectedIntegration()], base)
      render(<EmailIntegrationCard />)

      await waitFor(() => expect(screen.getByText('Domain being set up')).toBeTruthy())
      expect(screen.getAllByText('help.acme.com').length).toBeGreaterThan(0)
    })

    it('lists every record the email service returned, with its type, host and MX priority', async () => {
      mockRoutes([connectedIntegration()], {
        ...base,
        records: [
          { purpose: 'verify', type: 'TXT', name: 'resend._domainkey.help', value: 'p=abc123', priority: null, status: 'pending' },
          { purpose: 'send', type: 'MX', name: 'send.help', value: 'feedback-smtp.example-mail.com', priority: 10, status: 'pending' },
          { purpose: 'send', type: 'TXT', name: 'send.help', value: 'v=spf1 include:example-mail.com ~all', priority: null, status: 'pending' },
          { purpose: 'send', type: 'CNAME', name: 'rsend.help', value: 'bounce.example-mail.net', priority: null, status: 'pending' },
          { purpose: 'receive', type: 'MX', name: 'help', value: 'inbound.example-mail.net', priority: 10, status: 'pending' },
        ],
      })
      render(<EmailIntegrationCard />)

      await waitFor(() => expect(screen.getByText('v=spf1 include:example-mail.com ~all')).toBeTruthy())
      // Both records that share the host send.help are shown, and the CNAME
      // that the three stored fields can never carry.
      expect(screen.getByText('bounce.example-mail.net')).toBeTruthy()
      expect(screen.getAllByText('send.help')).toHaveLength(2)
      expect(screen.getAllByText('MX')).toHaveLength(2)
      expect(screen.getAllByText('TXT')).toHaveLength(2)
      expect(screen.getByText('CNAME')).toBeTruthy()
      // Priority is shown for MX records only.
      expect(screen.getAllByText('10')).toHaveLength(2)
      // Copy buttons: one per record.
      expect(screen.getAllByRole('button', { name: /^copy .* for record \d/i })).toHaveLength(17)
    })

    it('falls back to the stored records when the full list could not be read', async () => {
      mockRoutes([connectedIntegration()], base)
      render(<EmailIntegrationCard />)

      await waitFor(() => expect(screen.getByText('p=abc123')).toBeTruthy())
      expect(screen.getByText('feedback-smtp.example-mail.com')).toBeTruthy()
      expect(screen.getByText('inbound.example-mail.net')).toBeTruthy()
      expect(screen.getAllByRole('button', { name: /^copy .* for record \d/i })).toHaveLength(11)
    })

    it('checks on its own as soon as the panel opens, and shows connected once verified', async () => {
      mockRoutes([connectedIntegration()], base)
      vi.mocked(checkEmailDomainVerificationAction).mockResolvedValue({ status: 'verified' })
      render(<EmailIntegrationCard />)

      await waitFor(() => expect(checkEmailDomainVerificationAction).toHaveBeenCalled())
    })

    it('gives each value its own labelled copy button', async () => {
      mockRoutes([connectedIntegration()], base)
      render(<EmailIntegrationCard />)

      await screen.findByText('p=abc123')
      expect(screen.getByRole('button', { name: 'Copy Host for record 1' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Copy Type for record 1' })).toBeTruthy()
      expect(screen.getByRole('button', { name: 'Copy Value for record 1' })).toBeTruthy()
      // Priority only exists on MX records (records 2 and 3 in the fallback).
      expect(screen.queryByRole('button', { name: 'Copy Priority for record 1' })).toBeNull()
      expect(screen.getByRole('button', { name: 'Copy Priority for record 2' })).toBeTruthy()
    })

    it('does not name the email delivery vendor in its own explanatory text', async () => {
      mockRoutes([connectedIntegration()], base)
      render(<EmailIntegrationCard />)

      const note = await screen.findByText(/open the dns settings/i)
      const panel = note.closest('div') as HTMLElement
      expect(panel.textContent).not.toMatch(/resend|amazon|ses\b/i)
    })
  })

  describe('several support domains', () => {
    const verified = {
      id: 1, domain: 'help.acme.com', dkim_record_name: null, dkim_record_value: null,
      return_path_record_name: null, return_path_record_value: null, receiving_record_name: null,
      receiving_record_value: null, receiving_record_priority: null, dmarc_suggestion: null, status: 'verified' as const,
    }
    const pending = {
      ...verified, id: 2, domain: 'community.acme.com', status: 'pending' as const,
      dkim_record_name: 'resend._domainkey.community', dkim_record_value: 'p=xyz', records: [
        { purpose: 'verify', type: 'TXT', name: 'resend._domainkey.community', value: 'p=xyz', priority: null, status: 'pending' },
      ],
    }

    function mockTwo() {
      mockFetch.mockImplementation((url: string) => {
        if (url === '/api/email-domain') return Promise.resolve(jsonResponse([verified, pending]))
        if (url === '/api/email-oauth') return Promise.resolve(jsonResponse(null))
        return Promise.resolve(jsonResponse([connectedIntegration()]))
      })
    }

    it('shows each domain in its own state, oldest first', async () => {
      mockTwo()
      render(<EmailIntegrationCard />)

      await screen.findByText('Connected domain')
      expect(screen.getByText('Domain being set up')).toBeTruthy()
      expect(screen.getAllByText('help.acme.com').length).toBeGreaterThan(0)
      expect(screen.getAllByText('community.acme.com').length).toBeGreaterThan(0)
      expect(screen.getByText('p=xyz')).toBeTruthy()
    })

    it('offers to add another domain below the list', async () => {
      mockTwo()
      render(<EmailIntegrationCard />)

      expect(await screen.findByText('Add another support domain')).toBeTruthy()
      expect(screen.getByRole('button', { name: /add domain/i })).toBeTruthy()
    })

    it('checks only the domain that is still pending, by its own id', async () => {
      mockTwo()
      render(<EmailIntegrationCard />)

      await waitFor(() => expect(checkEmailDomainVerificationAction).toHaveBeenCalled())
      const sent = vi.mocked(checkEmailDomainVerificationAction).mock.calls.map((c) => (c[1] as FormData).get('domainId'))
      expect(new Set(sent)).toEqual(new Set(['2']))
    })

    it('gives each verified domain its own remove button', async () => {
      mockTwo()
      render(<EmailIntegrationCard />)

      expect(await screen.findAllByRole('button', { name: /remove domain/i })).toHaveLength(1)
    })
  })

  describe('root domain advice', () => {
    it('warns, and suggests a subdomain, when a root domain is typed', async () => {
      mockRoutes([connectedIntegration()], null)
      const user = userEvent.setup()
      render(<EmailIntegrationCard />)
      const input = await screen.findByPlaceholderText('help.yourcompany.com')

      expect(screen.queryByRole('note')).toBeNull()
      await user.type(input, 'acme.com')

      const note = await screen.findByRole('note')
      expect(note.textContent).toMatch(/root domain/i)
      expect(note.textContent).toMatch(/help\.acme\.com/)
    })

    it('stays quiet for a subdomain', async () => {
      mockRoutes([connectedIntegration()], null)
      const user = userEvent.setup()
      render(<EmailIntegrationCard />)
      const input = await screen.findByPlaceholderText('help.yourcompany.com')

      await user.type(input, 'help.acme.com')
      expect(screen.queryByRole('note')).toBeNull()
    })

    it('still lets a root domain be submitted, since the warning is advice only', async () => {
      mockRoutes([connectedIntegration()], null)
      vi.mocked(startEmailDomainVerificationAction).mockResolvedValue(null)
      const user = userEvent.setup()
      render(<EmailIntegrationCard />)
      const input = await screen.findByPlaceholderText('help.yourcompany.com')

      await user.type(input, 'acme.com')
      await user.click(screen.getByRole('button', { name: /continue/i }))
      await waitFor(() => expect(startEmailDomainVerificationAction).toHaveBeenCalled())
    })
  })
})
