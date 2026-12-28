// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { EmailIntegrationCard } from '@/components/settings/email'
import { saveEmailIntegrationAction } from '@/lib/actions/integrations'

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
    email_send_method: 'platform',
  }
}

const verifiedDomain = {
  id: 1,
  domain: 'acme.com',
  dkim_record_name: 'resend._domainkey.acme.com',
  dkim_record_value: 'p=abc123',
  return_path_record_name: 'send.acme.com',
  return_path_record_value: 'v=spf1 include:resend.net ~all',
  dmarc_suggestion: null,
  status: 'verified' as const,
}

const connectedMailbox = {
  id: 1,
  mailbox_address: 'support@gmail.com',
  provider: 'gmail' as const,
  status: 'connected' as const,
}

function jsonResponse(body: unknown) {
  return { ok: true, json: async () => body }
}

// Every endpoint the card reads has to be routed explicitly. /api/email-oauth
// in particular: falling through to the integrations array returns a truthy
// value, which the card reads as "a mailbox is already connected" and skips
// the chooser — silently turning a chooser test into a configured-state test.
function mockRoutes(opts: { integrations?: unknown[]; emailDomain?: unknown; oauth?: unknown } = {}) {
  mockFetch.mockImplementation((url: string) => {
    if (url === '/api/email-domain') return Promise.resolve(jsonResponse(opts.emailDomain ? [opts.emailDomain] : []))
    if (url === '/api/email-oauth') return Promise.resolve(jsonResponse(opts.oauth ?? null))
    return Promise.resolve(jsonResponse(opts.integrations ?? [connectedIntegration()]))
  })
}

/** The domain form's only distinguishing control. */
const DOMAIN_INPUT = 'help.yourcompany.com'

/**
 * Customer email only reaches answerLoops through a verified support domain.
 * A Gmail or Outlook mailbox sends replies and never brings mail in, so the
 * card used to mislead: it offered the two as alternatives ("pick one"), and
 * someone who picked the mailbox ended up with a connected channel that could
 * not receive a single email.
 *
 * Both halves are now shown together as two steps, so nobody has to guess
 * which one they need. These tests pin that: both steps are on screen from the
 * start, the copy says the mailbox does not receive mail, and a verified
 * domain and a connected mailbox can be on screen at once.
 */
describe('EmailSetupSection: receiving and sending are two steps shown together', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams.forEach((_v, k) => mockSearchParams.delete(k))
  })

  it('shows the domain form and the mailbox buttons together when nothing is configured, with no either/or chooser', async () => {
    mockRoutes()
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByPlaceholderText(DOMAIN_INPUT)).toBeTruthy())
    expect(screen.getByText(/1\. receive customer email/i)).toBeTruthy()
    expect(screen.getByText(/2\. send replies from your own mailbox/i)).toBeTruthy()
    expect(screen.getByRole('button', { name: /connect gmail/i })).toBeTruthy()
    expect(screen.getByRole('button', { name: /connect outlook/i })).toBeTruthy()

    expect(screen.queryByText(/how should mail reach/i)).toBeNull()
    expect(screen.queryByRole('button', { name: /use a different method/i })).toBeNull()
  })

  it('says the mailbox only sends replies and that customer email still needs the domain', async () => {
    mockRoutes()
    render(<EmailIntegrationCard />)

    await screen.findByPlaceholderText(DOMAIN_INPUT)
    expect(screen.getByText(/never reads its inbox/i).textContent).toMatch(/customer email still needs the domain/i)
  })

  it('recommends a support subdomain so existing company mail is not redirected', async () => {
    mockRoutes()
    render(<EmailIntegrationCard />)

    await screen.findByPlaceholderText(DOMAIN_INPUT)
    const hint = screen.getByText(/we recommend a support subdomain/i)
    expect(hint.textContent).toMatch(/help\.yourcompany\.com/)
    expect(hint.textContent).toMatch(/company mailboxes working/i)
  })

  it('shows a verified domain and a connected mailbox at the same time', async () => {
    mockRoutes({ emailDomain: verifiedDomain, oauth: connectedMailbox })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByRole('button', { name: /remove domain/i })).toBeTruthy())
    expect(screen.getByText('acme.com')).toBeTruthy()
    await waitFor(() => expect(screen.getByText('support@gmail.com')).toBeTruthy())
    // The form stays so another support domain can be added.
    expect(screen.getByRole('button', { name: /add domain/i })).toBeTruthy()
  })

  it('keeps the domain form available after a mailbox is connected, since the mailbox cannot receive mail', async () => {
    mockRoutes({ oauth: connectedMailbox })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('support@gmail.com')).toBeTruthy())
    expect(screen.getByPlaceholderText(DOMAIN_INPUT)).toBeTruthy()
  })
})

/**
 * The badge read "Active" the moment an email integration row existed, with no
 * domain verified and no mailbox connected — a green light on a channel that
 * could not receive a single message. Enabling the channel and being able to
 * take delivery are different questions, and the badge was answering the first
 * while appearing to answer the second.
 *
 * Three states now, driven by what is provably configured rather than by the
 * enabled flag alone. The amber middle state is the whole point of the change:
 * it is the only thing that tells someone their setup is unfinished, so a
 * regression that collapses it back into "Active" has to fail a test.
 */
describe('EmailIntegrationCard: status badge reflects deliverability, not just the enabled flag', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams.forEach((_v, k) => mockSearchParams.delete(k))
  })

  it('reads Inactive / Not connected when the channel is off', async () => {
    mockRoutes({ integrations: [] })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Inactive')).toBeTruthy())
    expect(screen.getByText('Not connected')).toBeTruthy()
    expect(screen.queryByText('Active')).toBeNull()
  })

  it('reads Needs setup / Setup incomplete when the channel is on but nothing is configured', async () => {
    mockRoutes()
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Needs setup')).toBeTruthy())
    expect(screen.getByText('Setup incomplete')).toBeTruthy()
    // The regression: this used to say Active with nothing able to deliver.
    expect(screen.queryByText('Active')).toBeNull()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('reads Active / Connected once a domain is verified', async () => {
    mockRoutes({ emailDomain: verifiedDomain })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Active')).toBeTruthy())
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.queryByText('Needs setup')).toBeNull()
    expect(screen.queryByText('Setup incomplete')).toBeNull()
  })

  it('does not read Active with only a mailbox connected, because a mailbox cannot receive customer email', async () => {
    mockRoutes({ oauth: connectedMailbox })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Needs setup')).toBeTruthy())
    expect(screen.getByText('Sending only, no inbound mail yet')).toBeTruthy()
    expect(screen.queryByText('Active')).toBeNull()
    expect(screen.queryByText('Connected')).toBeNull()
  })

  it('reads Active / Connected with a verified domain and a connected mailbox', async () => {
    mockRoutes({ emailDomain: verifiedDomain, oauth: connectedMailbox })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByText('Active')).toBeTruthy())
    expect(screen.getByText('Connected')).toBeTruthy()
    expect(screen.queryByText('Needs setup')).toBeNull()
  })
})

/**
 * Getting in used to mean filling three optional fields — allowed senders,
 * escalation address, confidence threshold — plus a deflection toggle, then
 * pressing a button labelled "Connect" that connected nothing: it wrote a row
 * and left the actual delivery setup for afterwards. Every one of those fields
 * is meaningless until mail has somewhere to arrive from.
 *
 * Turning the channel on is now one button with an empty form, and the tuning
 * fields live in the "Edit sender filters & deflections" editor that already
 * existed for them. These tests assert the fields are genuinely absent on the
 * way in, not merely collapsed, so re-adding one to the pre-connect path is
 * caught.
 */
describe('EmailIntegrationCard: pre-connect is a single action', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams.forEach((_v, k) => mockSearchParams.delete(k))
  })

  it('shows only a "Set up email" button, with none of the optional tuning fields', async () => {
    mockRoutes({ integrations: [] })
    render(<EmailIntegrationCard />)

    await waitFor(() => expect(screen.getByRole('button', { name: /set up email/i })).toBeTruthy())

    expect(screen.queryByPlaceholderText('example.com, partner@other.com')).toBeNull()
    expect(screen.queryByPlaceholderText('team@yourcompany.com')).toBeNull()
    expect(screen.queryByText(/allowed sender addresses/i)).toBeNull()
    expect(screen.queryByText(/escalation email/i)).toBeNull()
    expect(screen.queryByText(/confidence threshold/i)).toBeNull()
    expect(screen.queryByText('Automatic replies')).toBeNull()
    // And the old label that promised more than it did.
    expect(screen.queryByRole('button', { name: /^connect$/i })).toBeNull()
  })

  it('submits the empty form to saveEmailIntegrationAction when "Set up email" is pressed', async () => {
    mockRoutes({ integrations: [] })
    const user = userEvent.setup()
    render(<EmailIntegrationCard />)

    await user.click(await screen.findByRole('button', { name: /set up email/i }))

    await waitFor(() => expect(saveEmailIntegrationAction).toHaveBeenCalled())
  })

  it('reveals the tuning fields only through the editor, once connected', async () => {
    mockRoutes()
    const user = userEvent.setup()
    render(<EmailIntegrationCard />)

    const editButton = await screen.findByRole('button', { name: /edit sender filters/i })
    expect(screen.queryByPlaceholderText('example.com, partner@other.com')).toBeNull()

    await user.click(editButton)

    // Each of these is one of the absences asserted above, so finding them
    // here proves those assertions are testing something real.
    await waitFor(() => expect(screen.getByPlaceholderText('example.com, partner@other.com')).toBeTruthy())
    expect(screen.getByPlaceholderText('team@yourcompany.com')).toBeTruthy()
    expect(screen.getByText(/allowed sender addresses/i)).toBeTruthy()
    expect(screen.getByText(/escalation email/i)).toBeTruthy()
    expect(screen.getByText(/confidence threshold/i)).toBeTruthy()
    expect(screen.getByText('Automatic replies')).toBeTruthy()
  })
})

/**
 * The setup sections deliberately use mount-only effects. Their reload
 * functions close over callbacks recreated by EmailDeliverySection and must
 * not become effect dependencies: doing so refetches on every parent render.
 */
describe('EmailIntegrationCard: email setup sections fetch once on mount', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockSearchParams.forEach((_v, k) => mockSearchParams.delete(k))
  })

  function endpointCalls(url: string) {
    return mockFetch.mock.calls.filter((call) => call[0] === url).length
  }

  it('does not refetch the domain when the parent rerenders with a new callback identity', async () => {
    mockRoutes()
    const { rerender } = render(<EmailIntegrationCard />)
    await screen.findByPlaceholderText(DOMAIN_INPUT)
    await waitFor(() => expect(endpointCalls('/api/email-domain')).toBeGreaterThan(0))
    const afterMount = endpointCalls('/api/email-domain')

    rerender(<EmailIntegrationCard />)

    expect(endpointCalls('/api/email-domain')).toBe(afterMount)
  })

  it('does not refetch the mailbox when the parent rerenders with a new callback identity', async () => {
    mockRoutes()
    const { rerender } = render(<EmailIntegrationCard />)
    await screen.findByRole('button', { name: /connect gmail/i })
    await waitFor(() => expect(endpointCalls('/api/email-oauth')).toBeGreaterThan(0))
    const afterMount = endpointCalls('/api/email-oauth')

    rerender(<EmailIntegrationCard />)

    expect(endpointCalls('/api/email-oauth')).toBe(afterMount)
  })
})
