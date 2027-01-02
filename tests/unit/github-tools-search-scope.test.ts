import { beforeEach, describe, expect, it, vi } from 'vitest'

const { getInstallationOctokit } = vi.hoisted(() => ({ getInstallationOctokit: vi.fn() }))

vi.mock('@/lib/github/app', () => ({ getInstallationOctokit }))
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { searchCode } from '@/lib/github/tools'

const item = (fullName: string, path: string) => ({
  path,
  html_url: `https://github.com/${fullName}/blob/main/${path}`,
  sha: 'abc',
  repository: { full_name: fullName },
})

const search = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  search.mockResolvedValue({ data: { items: [] } })
  getInstallationOctokit.mockResolvedValue({ rest: { search: { code: search } } })
})

describe('repository code search scope', () => {
  it.each([
    'parseConfig repo:acme/other',
    'repo:acme/other parseConfig',
    'parseConfig org:acme',
    'parseConfig user:someone',
    'parseConfig -repo:acme/widgets',
    'parseConfig REPO:"acme/other"',
  ])('searches only the requested repository for "%s"', async (query) => {
    await searchCode(query, 'acme/widgets', 7)

    expect(search.mock.calls[0][0].q).toBe('parseConfig repo:acme/widgets')
  })

  it('keeps other search qualifiers', async () => {
    await searchCode('parseConfig language:ts path:lib', 'acme/widgets', 7)

    expect(search.mock.calls[0][0].q).toBe('parseConfig language:ts path:lib repo:acme/widgets')
  })

  it('returns only results from the requested repository', async () => {
    search.mockResolvedValue({ data: { items: [item('Acme/Widgets', 'a.ts'), item('acme/other', 'b.ts')] } })

    const result = (await searchCode('parseConfig', 'acme/widgets', 7)) as Array<{ path: string }>

    expect(result.map((r) => r.path)).toEqual(['a.ts'])
  })
})
