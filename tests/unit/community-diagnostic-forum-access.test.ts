import { beforeEach, describe, expect, it, vi } from 'vitest'
import { safeFetch } from '@/lib/http/safe-fetch'
import { resolveReportForumAccess } from '@/lib/marketing/diagnostic/forum-access'
import type { ResponseReport } from '@/lib/marketing/diagnostic/types'

vi.mock('@/lib/http/safe-fetch', () => ({ safeFetch: vi.fn() }))

const forum = 'https://forum.project.example.org/'
const repo = 'https://github.com/example/project'
const supportPage = 'https://project.example.org/support'
const report: ResponseReport = {
  period: '90d',
  startAt: '2026-09-30T00:00:00Z',
  endAt: '2026-12-29T00:00:00Z',
  sourceUrl: forum,
  sampledSource: 'discourse',
  threadsRead: 0,
  windowsRead: 0,
  windowsRequested: 3,
  eligible: 0,
  within24h: 0,
  after24h: 0,
  noPublicReply: 0,
  unknown: 0,
  medianFirstReplyMinutes: null,
  grade: null,
  examples: [],
}

function lookups() {
  return vi.mocked(safeFetch).mock.calls.map(([url]) => new URL(String(url)).href)
}

beforeEach(() => {
  vi.mocked(safeFetch).mockReset()
})

describe('diagnostic forum access', () => {
  it('identifies a challenge on a public forum without retrying or sending credentials', async () => {
    vi.mocked(safeFetch).mockResolvedValue(new Response('<p>Challenge</p>', {
      status: 403,
      headers: { 'Content-Type': 'text/html', 'cf-mitigated': 'challenge' },
    }))

    await expect(resolveReportForumAccess(report, 'discourse')).resolves.toEqual({ url: forum, state: 'blocked' })
    expect(lookups()).toEqual([`${forum}latest.json`])
    const [, request] = vi.mocked(safeFetch).mock.calls[0]
    expect(request?.publicOnly).toBe(true)
    const headers = new Headers(request?.headers)
    expect(headers.has('Authorization')).toBe(false)
    expect(headers.has('Cookie')).toBe(false)
  })

  it('distinguishes an unreadable forum from a confirmed blocked response', async () => {
    vi.mocked(safeFetch).mockRejectedValue(new Error('network unavailable'))

    await expect(resolveReportForumAccess(report, 'discourse')).resolves.toEqual({ url: forum, state: 'unavailable' })
    expect(lookups()).toEqual([`${forum}latest.json`])
  })

  it('keeps the submitted forum and neutral notice when the access check stalls', async () => {
    const abort = new AbortController()
    vi.mocked(safeFetch).mockImplementation(() => new Promise(() => {}))

    const coverage = resolveReportForumAccess(report, 'discourse', abort.signal)
    abort.abort()
    await expect(coverage).resolves.toEqual({ url: forum, state: 'unavailable' })
  })

  it('keeps the discovered forum after a slow access check', async () => {
    const abort = new AbortController()
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(new Response(`<a href="${forum}">community forum</a>`, {
        headers: { 'Content-Type': 'text/html' },
      }))
      .mockImplementationOnce(() => {
        abort.abort()
        return new Promise(() => {})
      })

    await expect(resolveReportForumAccess({
      ...report,
      sourceUrl: repo,
      sampledSource: 'github',
      supportLocation: { channel: 'Discord', evidence: 'official', sourceUrl: supportPage },
    }, 'github', abort.signal)).resolves.toEqual({ url: forum, state: 'unavailable' })
    expect(lookups()).toEqual([supportPage, `${forum}latest.json`])
  })

  it('leaves an already measured forum report alone', async () => {
    await expect(resolveReportForumAccess({ ...report, windowsRead: 2, threadsRead: 8 }, 'discourse')).resolves.toBeUndefined()
    expect(safeFetch).not.toHaveBeenCalled()
  })

  it('checks the community forum linked by the verified support page for a GitHub report', async () => {
    vi.mocked(safeFetch)
      .mockResolvedValueOnce(new Response('<p>Ask questions in the <a href="https://forum.project.example.org/">community forum</a>.</p>', {
        headers: { 'Content-Type': 'text/html' },
      }))
      .mockResolvedValueOnce(new Response(null, { status: 403 }))

    await expect(resolveReportForumAccess({
      ...report,
      sourceUrl: repo,
      sampledSource: 'github',
      windowsRead: 2,
      threadsRead: 11,
      supportLocation: { channel: 'Discord', evidence: 'official', sourceUrl: supportPage },
    }, 'github')).resolves.toEqual({ url: forum, state: 'blocked' })
    expect(lookups()).toEqual([supportPage, `${forum}latest.json`])
  })

  it('does not probe a forum destination with embedded credentials or an insecure protocol', async () => {
    vi.mocked(safeFetch).mockResolvedValue(new Response(`
      <a href="http://forum.project.example.org/">Community forum</a>
      <a href="https://reader@forum.project.example.org/">Support forum</a>
    `, { headers: { 'Content-Type': 'text/html' } }))

    await expect(resolveReportForumAccess({
      ...report,
      sourceUrl: repo,
      sampledSource: 'github',
      supportLocation: { channel: 'Discord', evidence: 'official', sourceUrl: supportPage },
    }, 'github')).resolves.toBeUndefined()
    expect(lookups()).not.toContain(`${forum}latest.json`)
    expect(lookups().every(url => new URL(url).protocol === 'https:' && !new URL(url).username)).toBe(true)
  })
})
