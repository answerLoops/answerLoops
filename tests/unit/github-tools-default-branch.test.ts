import { describe, it, expect, vi, beforeEach } from 'vitest'

// GitHub reads a repository's default branch when no ref is sent. readFile used
// to send `main`, so every read failed on a repository whose default branch has
// another name, and the model was told the file did not exist.

const { getContent } = vi.hoisted(() => ({ getContent: vi.fn() }))

vi.mock('@/lib/github/app', () => ({ getInstallationOctokit: vi.fn(async () => ({ rest: { repos: { getContent } } })) }))
vi.mock('@/lib/logger', () => ({ logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

import { readFile } from '@/lib/github/tools'

beforeEach(() => {
  vi.clearAllMocks()
  getContent.mockResolvedValue({ data: { content: Buffer.from('hello').toString('base64') } })
})

describe('readFile picks the branch', () => {
  it('sends no ref when none is given, so the default branch is read', async () => {
    expect(await readFile('README.md', 'acme/widgets', 7)).toBe('hello')
    expect(getContent.mock.calls[0][0].ref).toBeUndefined()
  })

  it('still reads the branch it is asked for', async () => {
    await readFile('README.md', 'acme/widgets', 7, 'release-2')
    expect(getContent.mock.calls[0][0].ref).toBe('release-2')
  })
})
