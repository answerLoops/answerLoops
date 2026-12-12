// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import { RepoSyncStatus } from '@/components/kb/repo-sync-status'
import { commitLinkInfo } from '@/lib/github/commit-link'

afterEach(cleanup)

const SHA = '0123456789abcdef0123456789abcdef01234567'

function repo(over: Partial<Parameters<typeof RepoSyncStatus>[0]['repo']> = {}) {
  return {
    owner: 'acme',
    repo: 'docs',
    kb_chunk_count: 12,
    kb_last_synced: '2026-03-04T12:00:00.000Z',
    kb_synced_commit: SHA as string | null,
    kb_paths: ['docs'] as string[] | null,
    kb_sync_result: null as Parameters<typeof RepoSyncStatus>[0]['repo']['kb_sync_result'],
    ...over,
  }
}

describe('RepoSyncStatus', () => {
  it('shows "Not yet synced" when there are no chunks, even if a sha exists', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_chunk_count: 0, kb_last_synced: null })} />)
    expect(container.textContent).toContain('Not yet synced')
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('shows the chunk count and the last-synced date', () => {
    const { container } = render(<RepoSyncStatus repo={repo()} />)
    const date = new Date('2026-03-04T12:00:00.000Z').toLocaleDateString()
    expect(container.textContent).toContain('12 chunks')
    expect(container.textContent).toContain(`last synced ${date}`)
  })

  it('shows "never" when there is no last-synced date', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_last_synced: null })} />)
    expect(container.textContent).toContain('last synced never')
  })

  it('links a valid sha with its first 7 characters, to the GitHub commit, in a new tab', () => {
    const { container } = render(<RepoSyncStatus repo={repo()} />)
    const link = screen.getByRole('link') as HTMLAnchorElement
    expect(link.textContent).toBe(SHA.slice(0, 7))
    expect(link.getAttribute('href')).toBe(`https://github.com/acme/docs/commit/${SHA}`)
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(container.textContent).toContain('docs at')
  })

  it.each([
    ['null', null],
    ['short', 'abc1234'],
    ['uppercase', SHA.toUpperCase()],
    ['non-hex', 'g'.repeat(40)],
    ['path characters', '../'.padEnd(40, 'a')],
    ['quote characters', `"onmouseover=x ${'a'.repeat(30)}`.slice(0, 40)],
    ['trailing newline', `${SHA}\n`],
    ['41 characters', `${SHA}a`],
    ['empty', ''],
  ])('renders no link when the sha is %s', (_name, sha) => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_synced_commit: sha })} />)
    expect(screen.queryByRole('link')).toBeNull()
    expect(container.textContent).toContain('12 chunks')
    expect(container.textContent).not.toContain('docs at')
  })

  it('URL-encodes owner and repo with special characters in the href', () => {
    render(<RepoSyncStatus repo={repo({ owner: 'a b/c', repo: 'x?y#z' })} />)
    const href = screen.getByRole('link').getAttribute('href')
    expect(href).toBe(`https://github.com/a%20b%2Fc/x%3Fy%23z/commit/${SHA}`)
  })
})

describe('RepoSyncStatus — docs folders', () => {
  const result = { synced: 3, skippedForRoom: 0, failed: 0, tooLarge: 0, missingFolders: [] as string[] }

  it('nudges to choose folders when none are chosen', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_paths: null })} />)
    expect(container.textContent).toContain('Choose your docs folders so only your docs are synced.')
  })

  it('lists the chosen folders', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_paths: ['content/docs', 'docs'] })} />)
    expect(container.textContent).toContain('Docs folders: content/docs, docs')
    expect(container.textContent).not.toContain('Choose your docs folders')
  })

  it('does not call a repo unsynced once it has synced', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_chunk_count: 0 })} />)
    expect(container.textContent).not.toContain('Not yet synced')
    expect(container.textContent).toContain('0 chunks')
  })

  it('names the repository root in words', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_paths: ['.', 'docs'] })} />)
    expect(container.textContent).toContain('Docs folders: repository root (top-level files), docs')
  })

  it('names a chosen folder that no longer exists', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: { ...result, missingFolders: ['guide'] } })} />)
    expect(container.textContent).toContain('guide no longer exists in the repo')
  })

  it('names the files that could not be read, each with its reason', () => {
    const failedFiles = [
      { path: 'content/docs/a.mdx', reason: 'GitHub returned no content for it' },
      { path: 'docs/b.md', reason: 'The connection dropped while saving it' },
    ]
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: { ...result, failed: 2, failedFiles } })} />)
    expect(container.textContent).toContain("2 files couldn't be read and will be retried")
    expect(container.textContent).toContain('content/docs/a.mdx: GitHub returned no content for it')
    expect(container.textContent).toContain('docs/b.md: The connection dropped while saving it')
    expect(container.textContent).not.toContain('more')
  })

  it('says how many more failed when only some are named', () => {
    const failedFiles = [{ path: 'docs/a.md', reason: 'It could not be processed' }]
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: { ...result, failed: 4, failedFiles } })} />)
    expect(container.textContent).toContain('and 3 more')
  })

  it('still shows the count for a result stored before files were named', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: { ...result, failed: 2 } })} />)
    expect(container.textContent).toContain("2 files couldn't be read and will be retried")
    expect(container.textContent).not.toContain('more')
  })

  it('says how many files did not fit, could not be read, or were too large', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: { ...result, skippedForRoom: 4, failed: 1, tooLarge: 2 } })} />)
    expect(container.textContent).toContain('4 files skipped because the knowledge base is full')
    expect(container.textContent).toContain("1 file couldn't be read and will be retried")
    expect(container.textContent).toContain('2 files too large to sync')
  })

  it('shows what the last sync changed', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: { ...result, updated: 3, added: 0, removed: 0, unchanged: 140 } })} />)
    expect(container.textContent).toContain('Last sync: 3 files updated, 140 unchanged')
  })

  it('shows no change line for a result without file changes', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: result })} />)
    expect(container.textContent).not.toContain('Last sync:')
    const { container: none } = render(<RepoSyncStatus repo={repo({ kb_sync_result: null })} />)
    expect(none.textContent).not.toContain('Last sync:')
  })

  it('shows no counts line when nothing was skipped', () => {
    const { container } = render(<RepoSyncStatus repo={repo({ kb_sync_result: result })} />)
    expect(container.textContent).not.toMatch(/skipped|couldn't be read|too large/)
  })
})

describe('commitLinkInfo', () => {
  it('returns short sha and url for a valid sha', () => {
    expect(commitLinkInfo('acme', 'docs', SHA)).toEqual({
      short: '0123456',
      url: `https://github.com/acme/docs/commit/${SHA}`,
    })
  })

  it('returns null for null, undefined, empty and malformed values', () => {
    for (const bad of [null, undefined, '', 'abc', SHA.toUpperCase(), `${SHA}/../x`, `${SHA.slice(0, 39)}"`]) {
      expect(commitLinkInfo('acme', 'docs', bad)).toBeNull()
    }
  })

  it('encodes owner and repo', () => {
    expect(commitLinkInfo('o/w', 'r p', SHA)?.url).toBe(`https://github.com/o%2Fw/r%20p/commit/${SHA}`)
  })
})
