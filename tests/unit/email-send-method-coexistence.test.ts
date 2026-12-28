import { describe, it, expect, vi, beforeEach } from 'vitest'

// A verified support domain brings customer email in; a connected Gmail or
// Outlook mailbox sends the replies. They are separate, so setting up or
// removing one must not move replies away from the other. These tests pin the
// sender setting each action leaves behind.

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  upsertIntegration: vi.fn(),
  listEmailDomains: vi.fn(),
  getEmailDomainById: vi.fn(),
  updateEmailDomainStatus: vi.fn(),
  deleteEmailDomain: vi.fn(),
  checkDomainStatus: vi.fn(),
  removeDomain: vi.fn(),
  getEmailOauthConnection: vi.fn(),
  deleteEmailOauthConnection: vi.fn(),
  revokeGmailToken: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: vi.fn() }))
vi.mock('@/lib/db/queries/email-oauth', () => ({
  getEmailOauthConnection: h.getEmailOauthConnection,
  deleteEmailOauthConnection: h.deleteEmailOauthConnection,
  markEmailOauthDisconnected: vi.fn(),
}))
vi.mock('@/lib/email/gmail', () => ({
  revokeGmailToken: h.revokeGmailToken,
  getValidGmailAccessToken: vi.fn(),
  sendGmail: vi.fn(),
}))
vi.mock('@/lib/email/outlook', () => ({
  revokeOutlookToken: vi.fn(),
  getValidOutlookAccessToken: vi.fn(),
  sendOutlook: vi.fn(),
}))
vi.mock('@/lib/db/queries/integrations', () => ({
  upsertIntegration: h.upsertIntegration, deleteIntegration: vi.fn(), getIntegration: vi.fn(), issueGoogleChatPairingCode: vi.fn(),
}))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => true) }))
vi.mock('@/lib/db/queries/discord-guilds', () => ({ updateDiscordGuildChannels: vi.fn(), removeDiscordGuild: vi.fn(), deleteDiscordConnection: vi.fn() }))
vi.mock('@/lib/db/queries/email-domains', () => ({
  listEmailDomains: h.listEmailDomains,
  getEmailDomainById: h.getEmailDomainById,
  getEmailDomainByDomain: vi.fn(),
  insertEmailDomain: vi.fn(),
  updateEmailDomainStatus: h.updateEmailDomainStatus,
  deleteEmailDomain: h.deleteEmailDomain,
  deleteAllEmailDomains: vi.fn(),
  MAX_EMAIL_DOMAINS_PER_ORG: 5,
}))
vi.mock('@/lib/email/domain', () => ({
  registerDomain: vi.fn(), checkDomainStatus: h.checkDomainStatus, removeDomain: h.removeDomain,
}))
vi.mock('@/lib/telegram/webhook', () => ({ registerTelegramWebhook: vi.fn() }))

const connectedGmail = { id: 1, org_id: 7, provider: 'gmail', mailbox_address: 'support@gmail.com', refresh_token: 'rt', status: 'connected' }
const lapsedGmail = { ...connectedGmail, status: 'disconnected' }
const domainRow = { id: 1, org_id: 7, domain: 'help.acme.example', provider_domain_id: 'dom_1', status: 'pending' }

const domainForm = () => {
  const fd = new FormData()
  fd.set('domainId', '1')
  return fd
}

const sendMethodSet = () => h.upsertIntegration.mock.calls.map((c) => c[0].emailSendMethod)

beforeEach(() => {
  vi.clearAllMocks()
  h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 7, userId: 3, role: 'owner', userName: null })
  h.getEmailDomainById.mockResolvedValue(domainRow)
  h.listEmailDomains.mockResolvedValue([])
  h.getEmailOauthConnection.mockResolvedValue(null)
  h.checkDomainStatus.mockResolvedValue({ status: 'verified' })
})

describe('verifying a support domain', () => {
  it('sends replies from the domain when no mailbox is connected', async () => {
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    await checkEmailDomainVerificationAction(null, domainForm())
    expect(sendMethodSet()).toEqual(['domain'])
  })

  it('leaves replies on the connected mailbox instead of moving them to the domain', async () => {
    h.getEmailOauthConnection.mockResolvedValue(connectedGmail)
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    await checkEmailDomainVerificationAction(null, domainForm())
    expect(sendMethodSet()).toEqual(['oauth'])
  })

  it('treats a lapsed mailbox as not connected', async () => {
    h.getEmailOauthConnection.mockResolvedValue(lapsedGmail)
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    await checkEmailDomainVerificationAction(null, domainForm())
    expect(sendMethodSet()).toEqual(['domain'])
  })

  it('changes no sender setting while verification is still pending', async () => {
    h.checkDomainStatus.mockResolvedValue({ status: 'pending' })
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    await checkEmailDomainVerificationAction(null, domainForm())
    expect(h.upsertIntegration).not.toHaveBeenCalled()
  })
})

describe('removing a support domain', () => {
  it('falls back to the platform address when no mailbox is connected', async () => {
    const { removeEmailDomainAction } = await import('@/lib/actions/integrations')
    await removeEmailDomainAction(null, domainForm())
    expect(sendMethodSet()).toEqual(['platform'])
  })

  it('keeps replies on the connected mailbox', async () => {
    h.getEmailOauthConnection.mockResolvedValue(connectedGmail)
    const { removeEmailDomainAction } = await import('@/lib/actions/integrations')
    await removeEmailDomainAction(null, domainForm())
    expect(sendMethodSet()).toEqual(['oauth'])
  })
})

describe('removing one of several support domains', () => {
  it('keeps the send method when another domain is still verified', async () => {
    h.listEmailDomains.mockResolvedValue([{ ...domainRow, id: 2, status: 'verified' }])
    const { removeEmailDomainAction } = await import('@/lib/actions/integrations')
    await removeEmailDomainAction(null, domainForm())
    expect(h.deleteEmailDomain).toHaveBeenCalledWith(7, 1)
    expect(h.upsertIntegration).not.toHaveBeenCalled()
  })

  it('only removes a domain that belongs to the workspace', async () => {
    h.getEmailDomainById.mockResolvedValue(null)
    const { removeEmailDomainAction } = await import('@/lib/actions/integrations')
    const result = await removeEmailDomainAction(null, domainForm())
    expect(h.getEmailDomainById).toHaveBeenCalledWith(7, 1)
    expect(result).toEqual({ error: 'No domain registered' })
    expect(h.removeDomain).not.toHaveBeenCalled()
    expect(h.deleteEmailDomain).not.toHaveBeenCalled()
  })

  it('rejects a missing or malformed domain id', async () => {
    const { removeEmailDomainAction } = await import('@/lib/actions/integrations')
    expect(await removeEmailDomainAction(null, new FormData())).toEqual({ error: 'No domain registered' })
    const bad = new FormData()
    bad.set('domainId', '1; DROP TABLE')
    expect(await removeEmailDomainAction(null, bad)).toEqual({ error: 'No domain registered' })
    expect(h.getEmailDomainById).not.toHaveBeenCalled()
  })
})

describe('disconnecting the mailbox', () => {
  it('falls back to the platform address when there is no verified domain', async () => {
    h.getEmailOauthConnection.mockResolvedValue(connectedGmail)
    h.listEmailDomains.mockResolvedValue([{ ...domainRow, status: 'pending' }])
    const { disconnectOauthAction } = await import('@/lib/actions/integrations')
    await disconnectOauthAction(null, domainForm())
    expect(h.deleteEmailOauthConnection).toHaveBeenCalledWith(7)
    expect(sendMethodSet()).toEqual(['platform'])
  })

  it('falls back to the verified domain, so replies keep coming from the company address', async () => {
    h.getEmailOauthConnection.mockResolvedValue(connectedGmail)
    h.listEmailDomains.mockResolvedValue([{ ...domainRow, status: 'verified' }])
    const { disconnectOauthAction } = await import('@/lib/actions/integrations')
    await disconnectOauthAction(null, domainForm())
    expect(sendMethodSet()).toEqual(['domain'])
  })
})
