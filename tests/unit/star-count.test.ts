import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getStarCount, repoSlug, resetStarCountCache } from '@/lib/self-host-prompts/star-count'
import { GITHUB_URL } from '@/lib/site'

// The star count beside the self-hosted star prompt (lib/self-host-prompts/star-count.ts).
// It is decoration: every failure must come back as null, never throw, and
// must not be retried on every page view.

const fetchMock = vi.fn()

beforeEach(() => {
  resetStarCountCache()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })

describe('repoSlug', () => {
  it('derives owner/repo from the canonical repository URL', () => {
    expect(repoSlug(GITHUB_URL)).toBe('answerLoops/answerLoops')
    expect(repoSlug('https://github.com/a/b.git')).toBe('a/b')
  })

  it('refuses anything that is not a GitHub repository URL', () => {
    expect(repoSlug('https://example.com/a/b')).toBeNull()
    expect(repoSlug('https://github.com/a')).toBeNull()
    expect(repoSlug('https://github.com/a/b/c')).toBeNull()
  })
})

describe('getStarCount', () => {
  it('reads stargazers_count from the public repository endpoint with a generic user agent', async () => {
    fetchMock.mockResolvedValueOnce(ok({ stargazers_count: 4321 }))
    expect(await getStarCount()).toBe(4321)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.github.com/repos/answerLoops/answerLoops')
    expect(init.headers['User-Agent']).toBe('answerLoops-self-hosted')
    expect(init.signal).toBeInstanceOf(AbortSignal)
    expect(init.cache).toBe('no-store')
  })

  it('serves the cached count for an hour, then fetches again', async () => {
    let t = 1_000_000
    const now = () => t
    fetchMock.mockResolvedValueOnce(ok({ stargazers_count: 10 })).mockResolvedValueOnce(ok({ stargazers_count: 11 }))
    expect(await getStarCount(now)).toBe(10)
    t += 59 * 60_000
    expect(await getStarCount(now)).toBe(10)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    t += 2 * 60_000
    expect(await getStarCount(now)).toBe(11)
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('shares one request between callers that arrive together', async () => {
    fetchMock.mockResolvedValueOnce(ok({ stargazers_count: 5 }))
    expect(await Promise.all([getStarCount(), getStarCount()])).toEqual([5, 5])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a network failure (offline or air-gapped)', () => Promise.reject(new TypeError('fetch failed'))],
    ['a timeout', () => Promise.reject(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))],
    ['a rate limit', () => Promise.resolve(new Response('{"message":"API rate limit exceeded"}', { status: 403 }))],
    ['a server error', () => Promise.resolve(new Response('', { status: 502 }))],
    ['a body without a count', () => Promise.resolve(ok({ message: 'Not Found' }))],
    ['a count that is not a whole number', () => Promise.resolve(ok({ stargazers_count: '12' }))],
    ['a body that is not JSON', () => Promise.resolve(new Response('<html>', { status: 200 }))],
  ])('gives null for %s', async (_label, respond) => {
    fetchMock.mockImplementationOnce(respond)
    await expect(getStarCount()).resolves.toBeNull()
  })

  it('ignores the body of a reply that is not a success', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ stargazers_count: 99 }), { status: 403 }))
    await expect(getStarCount()).resolves.toBeNull()
  })

  it('times out after about two seconds', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout')
    fetchMock.mockResolvedValueOnce(ok({ stargazers_count: 1 }))
    await getStarCount()
    expect(spy).toHaveBeenCalledWith(2000)
    spy.mockRestore()
  })

  it('remembers a failure for a while instead of retrying on every page view', async () => {
    let t = 0
    const now = () => t
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed')).mockResolvedValueOnce(ok({ stargazers_count: 7 }))
    expect(await getStarCount(now)).toBeNull()
    t += 5 * 60_000
    expect(await getStarCount(now)).toBeNull()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    t += 6 * 60_000
    expect(await getStarCount(now)).toBe(7)
  })
})
