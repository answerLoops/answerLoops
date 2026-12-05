import { describe, it, expect, vi, beforeEach } from 'vitest'

// Canary drift alerts (#712): the bell line, and alertCanaryDrift
// (lib/kb/canary-alerts.ts), which runs at the end of every canary check and
// must never throw. A drift rings the bell only: the daily email lists alerted
// canaries, so there is no separate drift email.

const h = vi.hoisted(() => ({
  createNotification: vi.fn(),
  sendSystemEmail: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: h.createNotification }))
// Any team email would go through this sender; a drift sends none.
vi.mock('@/lib/email/system', () => ({ sendSystemEmail: h.sendSystemEmail, systemEmailConfigured: () => true }))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

import { alertCanaryDrift, canaryDriftNotificationText } from '@/lib/kb/canary-alerts'

beforeEach(() => {
  vi.clearAllMocks()
  h.createNotification.mockResolvedValue(undefined)
  h.sendSystemEmail.mockResolvedValue(true)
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
    { canaryId: 2, question: 'Do you support SSO?', missing: [], stale: [{ phrase: 'LDAP', articleId: 12 }] },
  ]

  it('does nothing for an empty list', async () => {
    await alertCanaryDrift(7, [])
    expect(h.createNotification).not.toHaveBeenCalled()
    expect(h.sendSystemEmail).not.toHaveBeenCalled()
  })

  it('rings the bell once for the run and sends no email', async () => {
    await alertCanaryDrift(7, drifted)
    expect(h.createNotification).toHaveBeenCalledExactlyOnceWith(
      'kb_canary_failing',
      '2 canary questions stopped passing, including “How long do refunds take?”',
      null,
      7
    )
    expect(h.sendSystemEmail).not.toHaveBeenCalled()
  })

  it('logs a bell that cannot be saved and does not throw', async () => {
    h.createNotification.mockRejectedValue(new Error('db down'))
    await expect(alertCanaryDrift(7, drifted)).resolves.toBeUndefined()
    expect(h.logger.error).toHaveBeenCalledWith('canary drift notification could not be saved', expect.objectContaining({ orgId: 7 }))
    expect(h.sendSystemEmail).not.toHaveBeenCalled()
  })
})
