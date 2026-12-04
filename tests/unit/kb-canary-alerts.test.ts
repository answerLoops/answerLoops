import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Canary drift alerts (#712): the email builder (lib/email/canary-drift.ts),
// the bell line, and alertCanaryDrift (lib/kb/canary-alerts.ts), which runs at
// the end of every canary check and must never throw, must reach only owners
// and admins, and must try the bell and the email independently.

const h = vi.hoisted(() => ({
  createNotification: vi.fn(),
  getOrgMembers: vi.fn(),
  getOrg: vi.fn(),
  getCanaryArticleTitles: vi.fn(),
  sendSystemEmail: vi.fn(),
  systemEmailConfigured: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: h.createNotification }))
vi.mock('@/lib/db/queries/members', () => ({ getOrgMembers: h.getOrgMembers }))
vi.mock('@/lib/db/queries/orgs', () => ({ getOrg: h.getOrg }))
vi.mock('@/lib/db/queries/kb-canaries', () => ({ getCanaryArticleTitles: h.getCanaryArticleTitles }))
vi.mock('@/lib/email/system', () => ({ sendSystemEmail: h.sendSystemEmail, systemEmailConfigured: h.systemEmailConfigured }))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

import {
  canaryDriftEmail,
  canaryDriftReason,
  canariesPageUrl,
  renderCanaryDriftEmail,
  sendCanaryDriftEmail,
  type CanaryDriftEmailInput,
} from '@/lib/email/canary-drift'
import { alertCanaryDrift, canaryDriftNotificationText } from '@/lib/kb/canary-alerts'

const ORIGINAL_ENV = { ...process.env }
const URL_ = 'https://app.test/kb?tab=canaries'

const input = (over: Partial<CanaryDriftEmailInput> = {}): CanaryDriftEmailInput => ({
  workspaceName: 'Acme',
  canariesUrl: URL_,
  items: [{ question: 'How long do refunds take?', missing: ['14 days'], stale: [] }],
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  process.env.APP_URL = 'https://app.test'
  h.systemEmailConfigured.mockReturnValue(true)
  h.sendSystemEmail.mockResolvedValue(true)
  h.createNotification.mockResolvedValue(undefined)
  h.getOrg.mockResolvedValue({ id: 7, name: 'Acme' })
  h.getCanaryArticleTitles.mockResolvedValue({})
  h.getOrgMembers.mockResolvedValue([
    { email: 'owner@acme.test', role: 'owner' },
    { email: 'admin@acme.test', role: 'admin' },
    { email: 'member@acme.test', role: 'member' },
  ])
})

afterEach(() => {
  process.env = { ...ORIGINAL_ENV }
})

describe('canaryDriftReason', () => {
  it('names every missing phrase', () => {
    expect(canaryDriftReason({ question: 'q', missing: ['14 days', 'full refund'], stale: [] })).toBe(
      'The articles the assistant would use no longer include “14 days”, “full refund”.'
    )
  })

  it('names a ruled-out phrase and the article still holding it', () => {
    expect(canaryDriftReason({ question: 'q', missing: [], stale: [{ phrase: '30 days', articleTitle: 'Old refund policy' }] })).toBe(
      '“30 days” is still in “Old refund policy”.'
    )
  })

  it('says "an article" when the article holding the phrase was since deleted', () => {
    expect(canaryDriftReason({ question: 'q', missing: [], stale: [{ phrase: '30 days', articleTitle: null }] })).toBe(
      '“30 days” is still in an article the assistant would use.'
    )
  })

  it('combines missing and stale reasons in order', () => {
    expect(
      canaryDriftReason({
        question: 'q',
        missing: ['14 days'],
        stale: [
          { phrase: '30 days', articleTitle: 'Old policy' },
          { phrase: 'store credit', articleTitle: null },
        ],
      })
    ).toBe(
      'The articles the assistant would use no longer include “14 days”. “30 days” is still in “Old policy”. “store credit” is still in an article the assistant would use.'
    )
  })

  it('still says something when no detail was recorded', () => {
    expect(canaryDriftReason({ question: 'q', missing: [], stale: [] })).toBe('It no longer passes.')
  })

  it('shortens a long phrase to 120 characters and collapses its whitespace', () => {
    const long = `${'word '.repeat(60)}`
    const reason = canaryDriftReason({ question: 'q', missing: [long], stale: [] })
    const quoted = reason.slice(reason.indexOf('“') + 1, reason.indexOf('”'))
    expect(quoted).toHaveLength(120)
    expect(quoted.endsWith('…')).toBe(true)
    expect(quoted).not.toMatch(/\s{2}/)
  })

  it('shortens a long article title to 300 characters', () => {
    const reason = canaryDriftReason({ question: 'q', missing: [], stale: [{ phrase: 'x', articleTitle: 'T'.repeat(500) }] })
    const title = reason.slice(reason.lastIndexOf('“') + 1, reason.lastIndexOf('”'))
    expect(title).toHaveLength(300)
    expect(title.endsWith('…')).toBe(true)
  })
})

describe('canaryDriftEmail', () => {
  it('uses the singular subject and heading for one canary', () => {
    const { subject, blocks } = canaryDriftEmail(input())
    expect(subject).toBe('Acme: a canary question stopped passing')
    expect(blocks[0]).toEqual({ type: 'heading', text: 'A canary question stopped passing', tone: 'danger' })
    expect(blocks.filter((b) => b.type === 'item')).toHaveLength(1)
  })

  it('counts the canaries in the subject and heading for more than one', () => {
    const { subject, blocks } = canaryDriftEmail(
      input({
        items: [
          { question: 'A?', missing: ['a'], stale: [] },
          { question: 'B?', missing: [], stale: [{ phrase: 'b', articleTitle: null }] },
          { question: 'C?', missing: ['c'], stale: [] },
        ],
      })
    )
    expect(subject).toBe('Acme: 3 canary questions stopped passing')
    expect(blocks[0]).toMatchObject({ text: '3 canary questions stopped passing' })
    expect(blocks.filter((b) => b.type === 'item').map((b) => (b as { title: string }).title)).toEqual(['A?', 'B?', 'C?'])
  })

  it('shortens a long workspace name in the subject and a long question in its item', () => {
    const { subject, blocks } = canaryDriftEmail(
      input({ workspaceName: 'W'.repeat(100), items: [{ question: 'Q'.repeat(400), missing: ['x'], stale: [] }] })
    )
    expect(subject.split(':')[0]).toHaveLength(48)
    const item = blocks.find((b) => b.type === 'item') as { title: string }
    expect(item.title).toHaveLength(300)
    expect(item.title.endsWith('…')).toBe(true)
  })

  it('links the button and the plain URL to the canary questions tab', () => {
    const { blocks } = canaryDriftEmail(input())
    expect(blocks).toContainEqual({ type: 'button', label: 'Open canary questions', href: URL_ })
    expect(blocks).toContainEqual({ type: 'url', href: URL_ })
  })
})

describe('renderCanaryDriftEmail', () => {
  const hostile = input({
    workspaceName: '<i>Acme</i>',
    items: [
      {
        question: '<script>alert(1)</script> refunds?',
        missing: ['<b>14 days</b>'],
        stale: [{ phrase: '30 & "days"', articleTitle: '<img src=x onerror=alert(1)>' }],
      },
    ],
  })

  it('has an HTML part and a plain-text part that carry the question, the reason and the link', () => {
    const { subject, html, text } = renderCanaryDriftEmail(input({ items: [{ question: 'How long do refunds take?', missing: [], stale: [{ phrase: '30 days', articleTitle: 'Old policy' }] }] }))
    expect(subject).toBe('Acme: a canary question stopped passing')
    for (const phrase of ['How long do refunds take?', '“30 days” is still in “Old policy”.', URL_, 'Open canary questions']) {
      expect(text, phrase).toContain(phrase)
      expect(html, phrase).toContain(phrase)
    }
    expect(html).toContain(`href="${URL_}"`)
    expect(text).not.toMatch(/<\/?(p|a|div|h1|strong|br)[\s>]/i)
  })

  it('escapes owner-written text in the HTML part', () => {
    const { html, text } = renderCanaryDriftEmail(hostile)
    expect(html).not.toContain('<script>')
    expect(html).not.toContain('<b>14 days</b>')
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;script&gt;')
    // The plain-text part keeps what the owner typed.
    expect(text).toContain('<script>alert(1)</script> refunds?')
  })

  it('does not render an unsafe link as a button', () => {
    const { html } = renderCanaryDriftEmail(input({ canariesUrl: 'javascript:alert(1)' }))
    expect(html).not.toContain('href="javascript:')
  })
})

describe('canariesPageUrl', () => {
  it('lands on the canary questions tab of the app address, without a doubled slash', () => {
    process.env.APP_URL = 'https://app.test/'
    expect(canariesPageUrl()).toBe('https://app.test/kb?tab=canaries')
  })

  it('falls back to AUTH_URL, then localhost', () => {
    delete process.env.APP_URL
    delete process.env.NEXT_PUBLIC_APP_URL
    process.env.AUTH_URL = 'https://auth.test///'
    expect(canariesPageUrl()).toBe('https://auth.test/kb?tab=canaries')
    delete process.env.AUTH_URL
    delete process.env.NEXTAUTH_URL
    expect(canariesPageUrl()).toBe('http://localhost:3000/kb?tab=canaries')
  })
})

describe('sendCanaryDriftEmail', () => {
  it('sends through the system mailer with the built subject and blocks', async () => {
    expect(await sendCanaryDriftEmail(['owner@acme.test'], input())).toBe(true)
    expect(h.sendSystemEmail).toHaveBeenCalledWith({
      label: 'canary drift',
      to: ['owner@acme.test'],
      subject: 'Acme: a canary question stopped passing',
      blocks: canaryDriftEmail(input()).blocks,
    })
  })

  it('sends nothing without a mail service, recipients or items', async () => {
    h.systemEmailConfigured.mockReturnValue(false)
    expect(await sendCanaryDriftEmail(['owner@acme.test'], input())).toBe(false)
    h.systemEmailConfigured.mockReturnValue(true)
    expect(await sendCanaryDriftEmail([], input())).toBe(false)
    expect(await sendCanaryDriftEmail(['owner@acme.test'], input({ items: [] }))).toBe(false)
    expect(h.sendSystemEmail).not.toHaveBeenCalled()
  })
})

describe('canaryDriftNotificationText', () => {
  it('quotes the one question', () => {
    expect(canaryDriftNotificationText([{ question: 'How long do refunds take?' }])).toBe(
      'Canary question stopped passing: “How long do refunds take?”'
    )
  })

  it('counts several and quotes the first', () => {
    expect(canaryDriftNotificationText([{ question: 'A?' }, { question: 'B?' }])).toBe(
      '2 canary questions stopped passing, including “A?”'
    )
  })

  it('keeps a long question to one 120-character line', () => {
    const text = canaryDriftNotificationText([{ question: `${'Q'.repeat(100)}\n\n${'R'.repeat(100)}` }])
    const quoted = text.slice(text.indexOf('“') + 1, text.indexOf('”'))
    expect(quoted).toHaveLength(120)
    expect(quoted).not.toContain('\n')
    expect(quoted.endsWith('…')).toBe(true)
  })
})

describe('alertCanaryDrift', () => {
  const drifted = [
    { canaryId: 1, question: 'How long do refunds take?', missing: ['14 days'], stale: [{ phrase: '30 days', articleId: 11 }] },
    { canaryId: 2, question: 'Do you support SSO?', missing: [], stale: [{ phrase: 'LDAP', articleId: 12 }, { phrase: 'Kerberos', articleId: 11 }] },
  ]

  it('does nothing for an empty list', async () => {
    await alertCanaryDrift(7, [])
    expect(h.createNotification).not.toHaveBeenCalled()
    expect(h.getOrgMembers).not.toHaveBeenCalled()
    expect(h.sendSystemEmail).not.toHaveBeenCalled()
  })

  it('rings the bell once for the run and emails owners and admins once', async () => {
    h.getCanaryArticleTitles.mockResolvedValue({ 11: 'Old refund policy' })
    await alertCanaryDrift(7, drifted)

    expect(h.createNotification).toHaveBeenCalledExactlyOnceWith(
      'kb_canary_failing',
      '2 canary questions stopped passing, including “How long do refunds take?”',
      null,
      7
    )
    expect(h.sendSystemEmail).toHaveBeenCalledTimes(1)
    const email = h.sendSystemEmail.mock.calls[0][0]
    expect(email.to).toEqual(['owner@acme.test', 'admin@acme.test'])
    expect(email.subject).toBe('Acme: 2 canary questions stopped passing')
    const items = email.blocks.filter((b: { type: string }) => b.type === 'item')
    expect(items).toEqual([
      { type: 'item', title: 'How long do refunds take?', detail: 'The articles the assistant would use no longer include “14 days”. “30 days” is still in “Old refund policy”.' },
      { type: 'item', title: 'Do you support SSO?', detail: '“LDAP” is still in an article the assistant would use. “Kerberos” is still in “Old refund policy”.' },
    ])
    expect(email.blocks).toContainEqual({ type: 'button', label: 'Open canary questions', href: 'https://app.test/kb?tab=canaries' })
  })

  it('looks up every stale article title within the workspace', async () => {
    await alertCanaryDrift(7, drifted)
    expect(h.getCanaryArticleTitles).toHaveBeenCalledExactlyOnceWith(7, [11, 12, 11])
    expect(h.getOrgMembers).toHaveBeenCalledWith(7)
    expect(h.getOrg).toHaveBeenCalledWith(7)
  })

  it('sends one email per address, skipping members, viewers and people with no address', async () => {
    h.getOrgMembers.mockResolvedValue([
      { email: 'owner@acme.test', role: 'owner' },
      { email: 'owner@acme.test', role: 'admin' },
      { email: null, role: 'admin' },
      { email: '', role: 'owner' },
      { email: 'member@acme.test', role: 'member' },
      { email: 'viewer@acme.test', role: 'viewer' },
      { email: 'admin@acme.test', role: 'admin' },
    ])
    await alertCanaryDrift(7, drifted)
    expect(h.sendSystemEmail.mock.calls[0][0].to).toEqual(['owner@acme.test', 'admin@acme.test'])
  })

  it('sends no email and logs a warning when there is no owner or admin address', async () => {
    h.getOrgMembers.mockResolvedValue([{ email: 'member@acme.test', role: 'member' }])
    await alertCanaryDrift(7, drifted)
    expect(h.sendSystemEmail).not.toHaveBeenCalled()
    expect(h.logger.warn).toHaveBeenCalled()
    // The bell still rang.
    expect(h.createNotification).toHaveBeenCalledTimes(1)
  })

  it('falls back to a generic workspace name when the workspace cannot be found', async () => {
    h.getOrg.mockResolvedValue(null)
    await alertCanaryDrift(7, drifted.slice(0, 1))
    expect(h.sendSystemEmail.mock.calls[0][0].subject).toBe('Your workspace: a canary question stopped passing')
  })

  it('still emails when the bell cannot be saved, and logs the failure', async () => {
    h.createNotification.mockRejectedValue(new Error('db down'))
    await expect(alertCanaryDrift(7, drifted)).resolves.toBeUndefined()
    expect(h.sendSystemEmail).toHaveBeenCalledTimes(1)
    expect(h.logger.error).toHaveBeenCalledWith('canary drift notification could not be saved', expect.objectContaining({ orgId: 7 }))
  })

  it('still rings the bell when the email fails, and logs it without throwing', async () => {
    h.sendSystemEmail.mockRejectedValue(new Error('provider down'))
    await expect(alertCanaryDrift(7, drifted)).resolves.toBeUndefined()
    expect(h.createNotification).toHaveBeenCalledTimes(1)
    expect(h.logger.error).toHaveBeenCalledWith('canary drift email failed', expect.objectContaining({ orgId: 7 }))
  })

  for (const broken of ['getOrgMembers', 'getOrg', 'getCanaryArticleTitles'] as const) {
    it(`does not throw when ${broken} fails, and sends no email`, async () => {
      h[broken].mockRejectedValue(new Error('db down'))
      await expect(alertCanaryDrift(7, drifted)).resolves.toBeUndefined()
      expect(h.sendSystemEmail).not.toHaveBeenCalled()
      expect(h.createNotification).toHaveBeenCalledTimes(1)
      expect(h.logger.error).toHaveBeenCalled()
    })
  }

  it('does not throw when both the bell and the email fail', async () => {
    h.createNotification.mockRejectedValue(new Error('a'))
    h.sendSystemEmail.mockRejectedValue(new Error('b'))
    await expect(alertCanaryDrift(7, drifted)).resolves.toBeUndefined()
    expect(h.logger.error).toHaveBeenCalledTimes(2)
  })
})
