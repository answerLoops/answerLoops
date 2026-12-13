import { describe, it, expect, vi } from 'vitest'
import { EMPTY_DIGEST_COUNTS, type DigestCounts } from '@/lib/digest/lines'

vi.mock('@/lib/site', () => ({ appOrigin: () => 'https://app.test' }))

const { buildDailyDigestEmail } = await import('@/lib/email/daily-digest')

const ORG_ID = 7

const counts = (partial: Partial<DigestCounts>): DigestCounts => ({ ...EMPTY_DIGEST_COUNTS, ...partial })

const ALL: DigestCounts = {
  pastTarget: 3,
  waiting: 5,
  leads: 2,
  canaries: 4,
  limitEvents: 6,
  mailboxDisconnected: 1,
  overBudget: 1,
  resolved: 12,
}

function build(partial: Partial<DigestCounts>, orgName = 'Acme', kind: 'admin' | 'member' = 'admin') {
  const email = buildDailyDigestEmail({ orgId: ORG_ID, orgName, counts: counts(partial), kind })
  if (!email) throw new Error('expected an email')
  return email
}

const goLink = (path: string) => `https://app.test/go/${ORG_ID}?to=${encodeURIComponent(path)}`

// Each line: the count key, the copy for 1 and 2, its link label and path.
const LINES: { key: keyof DigestCounts; one: string; two: string; label: string; path: string }[] = [
  { key: 'pastTarget', one: '1 ticket past target', two: '2 tickets past target', label: 'Open tickets', path: '/tickets?pastTarget=1' },
  {
    key: 'waiting',
    one: '1 new ticket waiting for a reply',
    two: '2 new tickets waiting for a reply',
    label: 'Open tickets',
    path: '/tickets?status=open',
  },
  { key: 'leads', one: '1 new lead from AI Chat', two: '2 new leads from AI Chat', label: 'Open leads', path: '/leads' },
  {
    key: 'canaries',
    one: '1 canary question stopped passing',
    two: '2 canary questions stopped passing',
    label: 'Open canary questions',
    path: '/kb?tab=canaries',
  },
  {
    key: 'limitEvents',
    one: 'AI Chat hit or neared its daily limit 1 time',
    two: 'AI Chat hit or neared its daily limit 2 times',
    label: 'Open AI Chat',
    path: '/ai-chat',
  },
  {
    key: 'mailboxDisconnected',
    one: '1 mailbox disconnected',
    two: '2 mailboxes disconnected',
    label: 'Reconnect',
    path: '/integrations?tab=email',
  },
  {
    key: 'overBudget',
    one: 'Overage reached the monthly budget',
    two: 'Overage reached the monthly budget',
    label: 'Review budget',
    path: '/billing',
  },
]

describe('buildDailyDigestEmail', () => {
  it('returns null when every count is zero', () => {
    expect(buildDailyDigestEmail({ orgId: ORG_ID, orgName: 'Acme', counts: { ...EMPTY_DIGEST_COUNTS }, kind: 'admin' })).toBeNull()
  })

  describe.each(LINES)('the $key line', ({ key, one, two, label, path }) => {
    it('uses the singular noun for 1, with a checkbox and its link', () => {
      const { text, html } = build({ [key]: 1 })
      expect(text).toContain(`☐ ${one} · ${label} (${goLink(path)})`)
      expect(html).toContain(`☐ ${one}`)
      expect(html).toContain(`<a href="${goLink(path).replace(/&/g, '&amp;')}" style="color:#2563eb">${label}</a>`)
    })

    it('uses the plural noun for 2', () => {
      const { text, html } = build({ [key]: 2 })
      expect(text).toContain(`☐ ${two} · ${label}`)
      expect(html).toContain(`☐ ${two}`)
      // The budget line says the same thing for any count: there is one budget.
      if (one !== two) expect(text).not.toContain(one)
    })

    it('is left out when its count is zero', () => {
      const { text } = build({ resolved: 1 })
      expect(text).not.toContain(label)
    })
  })

  describe('the resolved line', () => {
    it('uses the singular for 1 and the plural for 2, with a tick and no link', () => {
      const single = build({ resolved: 1 })
      expect(single.text).toContain('✓ 1 ticket resolved\n')
      expect(single.html).toContain('✓ 1 ticket resolved</p>')
      expect(single.text).not.toContain('☐')

      const plural = build({ resolved: 2 })
      expect(plural.text).toContain('✓ 2 tickets resolved\n')
      expect(plural.html).toContain('✓ 2 tickets resolved</p>')
    })

    it('carries no link', () => {
      const { text } = build({ resolved: 2 })
      expect(text).not.toContain('/go/')
    })
  })

  it('shows every line in the fixed order, resolved last', () => {
    const { text } = build(ALL)
    const positions = [
      '☐ 3 tickets past target',
      '☐ 5 new tickets waiting for a reply',
      '☐ 2 new leads from AI Chat',
      '☐ 4 canary questions stopped passing',
      '☐ AI Chat hit or neared its daily limit 6 times',
      '☐ 1 mailbox disconnected',
      '✓ 12 tickets resolved',
    ].map((line) => text.indexOf(line))
    expect(positions.every((p) => p >= 0)).toBe(true)
    expect([...positions].sort((a, b) => a - b)).toEqual(positions)
  })

  it('opens with the heading and closes the list with the sign-in line', () => {
    const { text, html } = build(ALL)
    expect(text.startsWith('Acme: what needs you today\n')).toBe(true)
    expect(html).toContain('>Acme: what needs you today</h1>')
    expect(text).toContain('Sign in to answerLoops to work through these.')
    expect(text.indexOf('✓ 12 tickets resolved')).toBeLessThan(text.indexOf('Sign in to answerLoops'))
    expect(html).toContain('>answerLoops</p>')
  })

  describe('subject', () => {
    it('names the first two action lines in order', () => {
      expect(build(ALL).subject).toBe('Acme: 3 tickets past target, 5 new tickets waiting for a reply')
      expect(build({ leads: 2, mailboxDisconnected: 1, pastTarget: 3, resolved: 9 }).subject).toBe(
        'Acme: 3 tickets past target, 2 new leads from AI Chat'
      )
    })

    it('names the one action line when there is only one', () => {
      expect(build({ canaries: 1, resolved: 4 }).subject).toBe('Acme: 1 canary question stopped passing')
    })

    it('names the resolved count when nothing else is non-zero', () => {
      expect(build({ resolved: 4 }).subject).toBe('Acme: 4 tickets resolved')
      expect(build({ resolved: 1 }).subject).toBe('Acme: 1 ticket resolved')
    })

    it('keeps the subject on one line when the org name holds a line break', () => {
      const { subject } = build({ pastTarget: 1 }, 'Acme\r\nBcc: x')
      expect(subject).not.toMatch(/[\r\n]/)
      expect(subject).toBe('Acme Bcc: x: 1 ticket past target')
    })

    it('shortens a long org name in the subject so the counts still fit, and keeps it whole in the body', () => {
      const longName = 'A'.repeat(300)
      const email = build({ pastTarget: 3, leads: 2 }, longName)
      expect(email.subject).toBe(`${'A'.repeat(47)}…: 3 tickets past target, 2 new leads from AI Chat`)
      expect(email.text).toContain(longName)
    })
  })

  it('sends every link through /go/<orgId> to the page its line describes', () => {
    const { text, html } = build(ALL)
    const textLinks = [...text.matchAll(/https?:\/\/[^\s)]+/g)].map((m) => m[0])
    const htmlLinks = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1].replace(/&amp;/g, '&'))
    const expected = LINES.map((line) => goLink(line.path))
    expect(textLinks).toEqual(expected)
    expect(htmlLinks).toEqual(expected)
    for (const link of [...textLinks, ...htmlLinks]) {
      expect(link.startsWith(`https://app.test/go/${ORG_ID}?to=`)).toBe(true)
    }
  })

  it('uses the owner and admin footer for kind admin', () => {
    const { text, html } = build(ALL, 'Acme', 'admin')
    const footer = "You get this because you're an owner or admin of Acme. You can change it in Settings → Team."
    expect(text.trimEnd().endsWith(footer)).toBe(true)
    expect(html).toContain('You get this because you&#39;re an owner or admin of Acme. You can change it in Settings → Team.</p>')
    expect(text).not.toContain('an admin added you')
  })

  it('uses the member footer for kind member', () => {
    const { text, html } = build(ALL, 'Acme', 'member')
    const footer = 'You get this because an admin added you to the daily email for Acme. You can change it in Settings → Team.'
    expect(text.trimEnd().endsWith(footer)).toBe(true)
    expect(html).toContain(`${footer}</p>`)
    expect(text).not.toContain('owner or admin')
  })

  it('has no unsubscribe link and no token', () => {
    for (const kind of ['admin', 'member'] as const) {
      const { text, html, subject } = build(ALL, 'Acme', kind)
      for (const part of [text, html, subject]) {
        expect(part.toLowerCase()).not.toContain('unsubscribe')
        expect(part).not.toContain('token=')
      }
    }
  })

  it('escapes the org name in the HTML and keeps it plain in the text', () => {
    const name = '<script>alert(1)</script>'
    const { text, html } = build(ALL, name, 'member')
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;: what needs you today')
    expect(html).toContain('daily email for &lt;script&gt;alert(1)&lt;/script&gt;.')
    expect(text).toContain(`${name}: what needs you today`)
    expect(text).toContain(`daily email for ${name}.`)
  })
})
