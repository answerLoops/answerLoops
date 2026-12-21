// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import { NotionKBSection } from '@/components/dashboard/notion-kb-section'

/**
 * A sync that was already running when the page opened is resumed, and its
 * result line still raises the listing-limit note.
 */

vi.mock('next/link', () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => <a href={href}>{children}</a>,
}))
vi.mock('@/lib/actions/ingest-url', () => ({ ingestUrlAction: vi.fn() }))

const mockFetch = vi.fn()
vi.stubGlobal('fetch', mockFetch)

const CUT_OFF =
  'Notion lists more pages or databases than one sync can read, so the existing articles were kept and nothing was replaced'

function serve(finalDetail: string) {
  let jobCalls = 0
  mockFetch.mockImplementation((url: string) => {
    if (url.startsWith('/api/kb/sync-jobs')) {
      jobCalls++
      const job = jobCalls === 1 ? { status: 'running', total: 0, progress: 0 } : { status: 'succeeded', detail: finalDetail, syncedCount: 0 }
      return Promise.resolve({ ok: true, json: async () => job })
    }
    if (url.startsWith('/api/notion')) {
      return Promise.resolve({ ok: true, json: async () => ({ connection: { workspace_name: 'Acme HQ', kb_last_synced: null, kb_chunk_count: 8 } }) })
    }
    if (url.startsWith('/api/kb/sources')) {
      return Promise.resolve({
        ok: true,
        json: async () => ({ sources: [{ id: 42, filename: 'notion', file_type: 'notion', published: 1, chunk_count: 8, size_bytes: 2048 }], nextCursor: null }),
      })
    }
    return Promise.resolve({ ok: true, json: async () => ({}) })
  })
}

describe('NotionKBSection resuming a running sync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows the listing-limit note when the resumed sync finishes cut off by the limit', async () => {
    serve(CUT_OFF)
    render(<NotionKBSection onSynced={vi.fn()} />)
    expect(await screen.findByText(/so your existing Notion articles were kept/i, {}, { timeout: 4000 })).toBeTruthy()
  })

  it('shows no note when the resumed sync finishes normally', async () => {
    serve('Synced 3 chunks from Notion')
    render(<NotionKBSection onSynced={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Synced 3 chunks from Notion')).toBeTruthy(), { timeout: 4000 })
    expect(screen.queryByText(/existing Notion articles were kept/i)).toBeNull()
  })
})
