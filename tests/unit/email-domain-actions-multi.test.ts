import { describe, it, expect, vi, beforeEach } from 'vitest'

// An org can register several support domains. These pin the rules around
// adding and checking them: who may do it, how many, how often, that another
// workspace's domain is never touched, and that nothing is left behind at the
// email provider when a domain cannot be saved.

const h = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  rateLimitShared: vi.fn(),
  listEmailDomains: vi.fn(),
  getEmailDomainById: vi.fn(),
  getEmailDomainByDomain: vi.fn(),
  insertEmailDomain: vi.fn(),
  updateEmailDomainStatus: vi.fn(),
  registerDomain: vi.fn(),
  checkDomainStatus: vi.fn(),
  removeDomain: vi.fn(),
  upsertIntegration: vi.fn(),
  getEmailOauthConnection: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: h.requireOrgAccess }))
vi.mock('next/cache', () => ({ refresh: vi.fn() }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/db/queries/email-oauth', () => ({
  getEmailOauthConnection: h.getEmailOauthConnection,
  deleteEmailOauthConnection: vi.fn(),
  markEmailOauthDisconnected: vi.fn(),
}))
vi.mock('@/lib/email/gmail', () => ({ revokeGmailToken: vi.fn(), getValidGmailAccessToken: vi.fn(), sendGmail: vi.fn() }))
vi.mock('@/lib/email/outlook', () => ({ revokeOutlookToken: vi.fn(), getValidOutlookAccessToken: vi.fn(), sendOutlook: vi.fn() }))
vi.mock('@/lib/db/queries/integrations', () => ({
  upsertIntegration: h.upsertIntegration, deleteIntegration: vi.fn(), getIntegration: vi.fn(), issueGoogleChatPairingCode: vi.fn(),
}))
vi.mock('@/lib/billing/entitlements-server', () => ({ orgHasFeature: vi.fn(async () => true) }))
vi.mock('@/lib/db/queries/discord-guilds', () => ({ updateDiscordGuildChannels: vi.fn(), removeDiscordGuild: vi.fn(), deleteDiscordConnection: vi.fn() }))
vi.mock('@/lib/db/queries/email-domains', () => ({
  listEmailDomains: h.listEmailDomains,
  getEmailDomainById: h.getEmailDomainById,
  getEmailDomainByDomain: h.getEmailDomainByDomain,
  insertEmailDomain: h.insertEmailDomain,
  updateEmailDomainStatus: h.updateEmailDomainStatus,
  deleteEmailDomain: vi.fn(),
  deleteAllEmailDomains: vi.fn(),
  MAX_EMAIL_DOMAINS_PER_ORG: 5,
}))
vi.mock('@/lib/email/domain', () => ({
  registerDomain: h.registerDomain, checkDomainStatus: h.checkDomainStatus, removeDomain: h.removeDomain,
}))
// Whether a name is a platform domain depends on the deployment mode, so pin it:
// the hosted service reserves its own domains.
vi.mock('@/lib/email/platform-domains', () => ({
  isReservedPlatformDomain: (domain: string) => /(^|\.)answerloops\.(com|app)$/.test(domain),
}))
vi.mock('@/lib/telegram/webhook', () => ({ registerTelegramWebhook: vi.fn() }))

const registered = { providerDomainId: 'prov_new', dkim: null, returnPath: null, receiving: null }
const domainForm = (name: string) => {
  const fd = new FormData()
  fd.set('domain', name)
  return fd
}
const idForm = (id: string) => {
  const fd = new FormData()
  fd.set('domainId', id)
  return fd
}

beforeEach(() => {
  vi.clearAllMocks()
  h.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 7, userId: 3, role: 'owner', userName: null })
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.listEmailDomains.mockResolvedValue([])
  h.getEmailDomainByDomain.mockResolvedValue(null)
  h.registerDomain.mockResolvedValue(registered)
  h.insertEmailDomain.mockResolvedValue({ ok: true, domain: { id: 9 } })
  h.getEmailOauthConnection.mockResolvedValue(null)
})

describe('adding a support domain', () => {
  it('registers a second domain for a workspace that already has one', async () => {
    h.listEmailDomains.mockResolvedValue([{ id: 1, domain: 'help.acme.com', status: 'verified' }])
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await startEmailDomainVerificationAction(null, domainForm('community.acme.com'))
    expect(result).toBeNull()
    expect(h.registerDomain).toHaveBeenCalledWith('community.acme.com')
    expect(h.insertEmailDomain).toHaveBeenCalledWith(expect.objectContaining({ orgId: 7, domain: 'community.acme.com' }))
  })

  it('lower-cases the name before registering it', async () => {
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    await startEmailDomainVerificationAction(null, domainForm('Help.Acme.COM'))
    expect(h.registerDomain).toHaveBeenCalledWith('help.acme.com')
  })

  it('does nothing when the workspace already has that domain', async () => {
    h.listEmailDomains.mockResolvedValue([{ id: 1, domain: 'help.acme.com', status: 'pending' }])
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    expect(await startEmailDomainVerificationAction(null, domainForm('help.acme.com'))).toBeNull()
    expect(h.registerDomain).not.toHaveBeenCalled()
  })

  it('stops at the per-workspace limit before calling the email provider', async () => {
    h.listEmailDomains.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({ id: i + 1, domain: `d${i}.acme.com`, status: 'verified' }))
    )
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await startEmailDomainVerificationAction(null, domainForm('six.acme.com'))
    expect(result?.error).toMatch(/up to 5 support domains/)
    expect(h.registerDomain).not.toHaveBeenCalled()
  })

  it('is rate limited per workspace', async () => {
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 120_000 })
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await startEmailDomainVerificationAction(null, domainForm('help.acme.com'))
    expect(h.rateLimitShared).toHaveBeenCalledWith('email-domain-add:7', expect.any(Number), expect.any(Number))
    expect(result?.error).toMatch(/Too many domain attempts/)
    expect(h.registerDomain).not.toHaveBeenCalled()
  })

  it('answers a domain held by another workspace without saying whose it is', async () => {
    h.getEmailDomainByDomain.mockResolvedValue({ id: 50, org_id: 99, domain: 'help.other.com' })
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await startEmailDomainVerificationAction(null, domainForm('help.other.com'))
    expect(result?.error).toMatch(/can't be used/)
    expect(JSON.stringify(result)).not.toMatch(/another workspace|99/)
    expect(h.registerDomain).not.toHaveBeenCalled()
  })

  it('removes the provider registration when the domain cannot be saved, so none is left behind', async () => {
    h.insertEmailDomain.mockResolvedValue({ ok: false, reason: 'taken' })
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await startEmailDomainVerificationAction(null, domainForm('help.acme.com'))
    expect(result?.error).toMatch(/can't be used/)
    expect(h.removeDomain).toHaveBeenCalledWith('prov_new')
  })

  it('also cleans up when the limit is hit at the same moment as another request', async () => {
    h.insertEmailDomain.mockResolvedValue({ ok: false, reason: 'limit' })
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await startEmailDomainVerificationAction(null, domainForm('help.acme.com'))
    expect(result?.error).toMatch(/up to 5 support domains/)
    expect(h.removeDomain).toHaveBeenCalledWith('prov_new')
  })

  it('refuses an answerLoops platform domain', async () => {
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await startEmailDomainVerificationAction(null, domainForm('answerloops.com'))
    expect(result?.error).toMatch(/belongs to answerLoops/)
    expect(h.registerDomain).not.toHaveBeenCalled()
  })

  it.each(['', 'not a domain', 'a..b.com', 'evil.com/path', '-bad.com', 'x.com; drop'])(
    'rejects the malformed name %j before doing anything',
    async (name) => {
      const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
      const result = await startEmailDomainVerificationAction(null, domainForm(name))
      expect(result?.error).toBeTruthy()
      expect(h.registerDomain).not.toHaveBeenCalled()
    }
  )

  it('requires an owner or admin', async () => {
    h.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Forbidden' })
    const { startEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    expect(await startEmailDomainVerificationAction(null, domainForm('help.acme.com'))).toEqual({ error: 'Forbidden' })
    expect(h.requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
    expect(h.registerDomain).not.toHaveBeenCalled()
  })
})

describe('checking a support domain', () => {
  const pending = (over: Record<string, unknown> = {}) => ({
    id: 4, org_id: 7, domain: 'help.acme.com', provider_domain_id: 'prov_4', status: 'pending', last_checked_at: null, ...over,
  })

  it('only looks up a domain that belongs to the workspace', async () => {
    h.getEmailDomainById.mockResolvedValue(null)
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await checkEmailDomainVerificationAction(null, idForm('4'))
    expect(h.getEmailDomainById).toHaveBeenCalledWith(7, 4)
    expect(result).toEqual({ error: 'No domain registered' })
    expect(h.checkDomainStatus).not.toHaveBeenCalled()
  })

  it('rejects an id that is not a positive whole number', async () => {
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    for (const bad of ['', 'abc', '-1', '0', '1.5']) {
      expect(await checkEmailDomainVerificationAction(null, idForm(bad))).toEqual({ error: 'No domain registered' })
    }
    expect(h.getEmailDomainById).not.toHaveBeenCalled()
  })

  it('records the result against that one domain', async () => {
    h.getEmailDomainById.mockResolvedValue(pending())
    h.checkDomainStatus.mockResolvedValue({ status: 'verified' })
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await checkEmailDomainVerificationAction(null, idForm('4'))
    expect(h.checkDomainStatus).toHaveBeenCalledWith('prov_4')
    expect(h.updateEmailDomainStatus).toHaveBeenCalledWith(7, 4, 'verified')
    expect(result).toEqual({ status: 'verified' })
  })

  it('answers from the saved status instead of calling the provider again within seconds', async () => {
    h.getEmailDomainById.mockResolvedValue(pending({ last_checked_at: new Date(Date.now() - 2_000).toISOString() }))
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    const result = await checkEmailDomainVerificationAction(null, idForm('4'))
    expect(result).toEqual({ status: 'pending' })
    expect(h.checkDomainStatus).not.toHaveBeenCalled()
  })

  it('checks again once enough time has passed', async () => {
    h.getEmailDomainById.mockResolvedValue(pending({ last_checked_at: new Date(Date.now() - 60_000).toISOString() }))
    h.checkDomainStatus.mockResolvedValue({ status: 'pending' })
    const { checkEmailDomainVerificationAction } = await import('@/lib/actions/integrations')
    await checkEmailDomainVerificationAction(null, idForm('4'))
    expect(h.checkDomainStatus).toHaveBeenCalledTimes(1)
  })
})
