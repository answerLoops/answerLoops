import { describe, it, expect, vi, beforeEach } from 'vitest'

// sendTestEmailAction sends one fixed message from the connected mailbox to
// that same mailbox. These tests pin down who may call it, that the recipient
// can never come from the request, and what each failure does to the
// connection.

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  rateLimitShared: vi.fn(),
  getEmailOauthConnection: vi.fn(),
  markEmailOauthDisconnected: vi.fn(),
  getValidGmailAccessToken: vi.fn(),
  sendGmail: vi.fn(),
  getValidOutlookAccessToken: vi.fn(),
  sendOutlook: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/db/queries/email-oauth', () => ({
  getEmailOauthConnection: h.getEmailOauthConnection,
  deleteEmailOauthConnection: vi.fn(),
  markEmailOauthDisconnected: h.markEmailOauthDisconnected,
}))
vi.mock('@/lib/email/gmail', () => ({
  revokeGmailToken: vi.fn(),
  getValidGmailAccessToken: h.getValidGmailAccessToken,
  sendGmail: h.sendGmail,
}))
vi.mock('@/lib/email/outlook', () => ({
  revokeOutlookToken: vi.fn(),
  getValidOutlookAccessToken: h.getValidOutlookAccessToken,
  sendOutlook: h.sendOutlook,
}))
vi.mock('@/lib/db/queries/integrations', () => ({
  upsertIntegration: vi.fn(), deleteIntegration: vi.fn(), getIntegration: vi.fn(), issueGoogleChatPairingCode: vi.fn(),
}))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => true) }))
vi.mock('@/lib/db/queries/discord-guilds', () => ({ updateDiscordGuildChannels: vi.fn(), removeDiscordGuild: vi.fn(), deleteDiscordConnection: vi.fn() }))
vi.mock('@/lib/db/queries/email-domains', () => ({
  listEmailDomains: vi.fn(async () => []), getEmailDomainById: vi.fn(async () => null), getEmailDomainByDomain: vi.fn(async () => null), insertEmailDomain: vi.fn(), updateEmailDomainStatus: vi.fn(), deleteEmailDomain: vi.fn(), deleteAllEmailDomains: vi.fn(), MAX_EMAIL_DOMAINS_PER_ORG: 5,
}))
vi.mock('@/lib/email/domain', () => ({ registerDomain: vi.fn(), checkDomainStatus: vi.fn(), removeDomain: vi.fn() }))
vi.mock('@/lib/telegram/webhook', () => ({ registerTelegramWebhook: vi.fn() }))

const gmailConnection = {
  id: 1, org_id: 7, provider: 'gmail', mailbox_address: 'support@gmail.com',
  access_token: 'at', access_token_expires_at: null, refresh_token: 'rt', granted_scope: 'x',
  status: 'connected' as const, disconnected_at: null, created_at: '', updated_at: '',
}

async function run(formData = new FormData()) {
  const { sendTestEmailAction } = await import('@/lib/actions/integrations')
  return sendTestEmailAction(null, formData)
}

describe('sendTestEmailAction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 7, userId: 3, role: 'owner', userName: null })
    h.rateLimitShared.mockResolvedValue({ ok: true })
    h.getEmailOauthConnection.mockResolvedValue(gmailConnection)
    h.getValidGmailAccessToken.mockResolvedValue('token')
    h.sendGmail.mockResolvedValue({ success: true })
  })

  it('does nothing for someone who is not an owner or admin', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'You do not have permission to do that.' })
    expect(await run()).toEqual({ error: 'You do not have permission to do that.' })
    expect(h.sendGmail).not.toHaveBeenCalled()
    expect(h.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
  })

  it('refuses once the rate limit is reached', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 120_000 })
    expect(await run()).toEqual({ error: expect.stringContaining('Too many test emails') })
    expect(h.sendGmail).not.toHaveBeenCalled()
  })

  it('asks for a connection when none exists or it was lost', async () => {
    h.getEmailOauthConnection.mockResolvedValue(null)
    expect(await run()).toEqual({ error: expect.stringContaining('No mailbox is connected') })
    h.getEmailOauthConnection.mockResolvedValue({ ...gmailConnection, status: 'disconnected' })
    expect(await run()).toEqual({ error: expect.stringContaining('No mailbox is connected') })
    expect(h.sendGmail).not.toHaveBeenCalled()
  })

  it('sends from the connected mailbox to itself and ignores any recipient in the request', async () => {
    const fd = new FormData()
    fd.set('to', 'someone-else@example.com')
    expect(await run(fd)).toEqual({ sentTo: 'support@gmail.com' })
    expect(h.sendGmail).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ to: 'support@gmail.com', from: 'support@gmail.com', subject: 'answerLoops test email' })
    )
  })

  it('sends through Outlook for an Outlook connection', async () => {
    h.getEmailOauthConnection.mockResolvedValue({ ...gmailConnection, provider: 'outlook', mailbox_address: 'me@outlook.com' })
    h.getValidOutlookAccessToken.mockResolvedValue('otoken')
    h.sendOutlook.mockResolvedValue({ success: true, rfcMessageId: '<a@b>', providerMessageId: 'p' })
    expect(await run()).toEqual({ sentTo: 'me@outlook.com' })
    expect(h.sendOutlook).toHaveBeenCalledWith('otoken', expect.objectContaining({ to: 'me@outlook.com' }))
    expect(h.sendGmail).not.toHaveBeenCalled()
  })

  it('marks the connection lost when the provider says the grant is gone', async () => {
    h.getValidGmailAccessToken.mockResolvedValue({ error: 'reauth_required' })
    expect(await run()).toEqual({ error: expect.stringContaining('Reconnect') })
    expect(h.markEmailOauthDisconnected).toHaveBeenCalledWith(7)
    expect(h.sendGmail).not.toHaveBeenCalled()
  })

  it('leaves the connection alone when the provider is only temporarily unavailable', async () => {
    h.getValidGmailAccessToken.mockResolvedValue({ error: 'temporarily_unavailable' })
    expect(await run()).toEqual({ error: expect.stringContaining('could not be reached') })
    expect(h.markEmailOauthDisconnected).not.toHaveBeenCalled()
  })

  it('reports a refused send without changing the connection', async () => {
    h.sendGmail.mockResolvedValue({ error: 'Gmail API returned 403', outcome: 'not_sent' })
    expect(await run()).toEqual({ error: expect.stringContaining('did not accept the test email') })
    expect(h.markEmailOauthDisconnected).not.toHaveBeenCalled()
  })
})
