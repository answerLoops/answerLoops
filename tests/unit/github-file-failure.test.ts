import { describe, it, expect } from 'vitest'
import { describeFileFailure, recordFileFailure, MAX_NAMED_FAILURES } from '@/lib/github/file-failure'
import type { RepoSyncResult } from '@/types'

const fresh = (): RepoSyncResult => ({ synced: 0, skippedForRoom: 0, failed: 0, tooLarge: 0, missingFolders: [] })

describe('describeFileFailure', () => {
  it('says GitHub returned nothing when the read came back empty', () => {
    expect(describeFileFailure(null)).toBe('GitHub returned no content for it')
  })

  it.each([
    [404, 'GitHub no longer has it at this commit'],
    [403, 'GitHub limited access while reading it'],
    [429, 'GitHub limited access while reading it'],
    [502, 'GitHub had a problem while reading it'],
  ])('maps GitHub status %i to a plain sentence', (status, expected) => {
    expect(describeFileFailure(Object.assign(new Error('x'), { status }))).toBe(expected)
  })

  it('recognises a dropped database connection', () => {
    expect(describeFileFailure(new Error('prepared statement "abc" does not exist'))).toBe('The connection dropped while saving it')
    expect(describeFileFailure(new Error('connect ETIMEDOUT'))).toBe('The connection dropped while saving it')
  })

  it('recognises an AI provider failure', () => {
    expect(describeFileFailure(new Error('embedding request failed'))).toBe('The AI provider could not process it')
  })

  it('falls back to a generic reason for anything else', () => {
    expect(describeFileFailure(new Error('weird'))).toBe('It could not be processed')
    expect(describeFileFailure('a string')).toBe('It could not be processed')
  })

  it('never repeats the error text, which may name internals', () => {
    const reason = describeFileFailure(new Error('relation "kb_source_files" violates constraint secret-detail'))
    expect(reason).not.toMatch(/kb_source_files|constraint|secret-detail/)
  })
})

describe('recordFileFailure', () => {
  it('counts the file and names it with its reason', () => {
    const r = fresh()
    recordFileFailure(r, 'docs/a.md', Object.assign(new Error('x'), { status: 404 }))
    expect(r.failed).toBe(1)
    expect(r.failedFiles).toEqual([{ path: 'docs/a.md', reason: 'GitHub no longer has it at this commit' }])
  })

  it('names at most the cap but still counts every failure', () => {
    const r = fresh()
    for (let i = 0; i < MAX_NAMED_FAILURES + 5; i++) recordFileFailure(r, `docs/${i}.md`, null)
    expect(r.failed).toBe(MAX_NAMED_FAILURES + 5)
    expect(r.failedFiles).toHaveLength(MAX_NAMED_FAILURES)
  })
})
