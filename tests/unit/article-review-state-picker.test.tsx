// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

/**
 * Choosing the article that replaces another: the title search waits for two
 * characters and a pause in typing, never offers the article being replaced,
 * keeps a slow earlier answer from overwriting a newer one, says so when
 * nothing matches or the search fails, and submits the chosen id.
 */

const h = vi.hoisted(() => ({ supersedeArticleAction: vi.fn(), fetchMock: vi.fn() }))
vi.mock('@/lib/actions/kb', () => ({
  flagArticleForReviewAction: vi.fn(),
  clearReviewFlagAction: vi.fn(),
  supersedeArticleAction: h.supersedeArticleAction,
  restoreArticleAction: vi.fn(),
}))
vi.stubGlobal('fetch', h.fetchMock)

const CURRENT = { state: 'current', at: null, by_name: null, note: null, replacement: null } as const

const reply = (titles: { id: number; question: string }[], ok = true) =>
  Promise.resolve({ ok, status: ok ? 200 : 500, json: () => Promise.resolve({ titles }) } as Response)

async function openPicker() {
  const { ArticleReviewStateControl } = await import('@/components/dashboard/article-review-state')
  render(<ArticleReviewStateControl articleId={9} review={CURRENT} canSupersede />)
  fireEvent.click(screen.getByRole('button', { name: /^mark as superseded$/i }))
}

const box = () => screen.getByLabelText(/search for the replacement article/i)
const type = (value: string) => fireEvent.change(box(), { target: { value } })
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const titleCalls = () => h.fetchMock.mock.calls.map(([url]) => url as string)

beforeEach(() => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  h.supersedeArticleAction.mockResolvedValue({ ok: true })
  h.fetchMock.mockImplementation(() => reply([]))
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('replacement article search', () => {
  it('limits the search text to what the title search accepts', async () => {
    const { TITLE_SEARCH_MAX } = await import('@/lib/kb/review-state')
    await openPicker()
    expect(box().getAttribute('maxlength')).toBe(String(TITLE_SEARCH_MAX))
  })

  it('hides an earlier search\'s list once the text changes, until the new search answers', async () => {
    h.fetchMock.mockImplementation((url: string) => reply(url.endsWith('q=ab') ? [{ id: 1, question: 'About billing' }] : []))
    await openPicker()
    type('ab')
    await advance(400)
    expect(screen.getByText('About billing')).toBeTruthy()
    // Shorten below the minimum, then grow again: the old list must not come back.
    type('a')
    expect(screen.queryByText('About billing')).toBeNull()
    type('ac')
    expect(screen.queryByText('About billing')).toBeNull()
  })

  it('sends nothing for a single character', async () => {
    await openPicker()
    type('a')
    await advance(1000)
    expect(h.fetchMock).not.toHaveBeenCalled()
  })

  it('sends one request after typing pauses for two or more characters', async () => {
    await openPicker()
    type('re')
    await advance(200)
    type('res')
    await advance(200)
    expect(h.fetchMock).not.toHaveBeenCalled()
    await advance(150)
    expect(titleCalls()).toEqual(['/api/kb/titles?q=res'])
  })

  it('encodes the query', async () => {
    await openPicker()
    type('a&b c')
    await advance(300)
    expect(titleCalls()).toEqual(['/api/kb/titles?q=a%26b%20c'])
  })

  it('does not offer the article being replaced', async () => {
    h.fetchMock.mockImplementation(() =>
      reply([
        { id: 9, question: 'This very article' },
        { id: 10, question: 'Another one' },
      ])
    )
    await openPicker()
    type('ar')
    await advance(300)
    expect(screen.getByRole('button', { name: 'Another one' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'This very article' })).toBeNull()
  })

  it('submits the id of the chosen result', async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('an')
    await advance(300)
    fireEvent.click(screen.getByRole('button', { name: 'Another one' }))
    const submit = screen.getAllByRole('button', { name: /^mark as superseded$/i }).at(-1)!
    expect((submit as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(submit)
    await act(async () => { await vi.advanceTimersByTimeAsync(0) })
    expect(h.supersedeArticleAction).toHaveBeenCalledOnce()
    const fd = h.supersedeArticleAction.mock.calls[0][1] as FormData
    expect(fd.get('articleId')).toBe('9')
    expect(fd.get('replacementKind')).toBe('article')
    expect(fd.get('replacementArticleId')).toBe('10')
  })

  it('lets the person change a chosen article and search again', async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('an')
    await advance(300)
    fireEvent.click(screen.getByRole('button', { name: 'Another one' }))
    fireEvent.click(screen.getByRole('button', { name: /change article/i }))
    expect(box()).toBeTruthy()
  })

  it('says when nothing matches', async () => {
    await openPicker()
    type('zz')
    await advance(300)
    expect(screen.getByText('No matching articles.')).toBeTruthy()
  })

  it('says when the search fails', async () => {
    h.fetchMock.mockImplementation(() => reply([], false))
    await openPicker()
    type('zz')
    await advance(300)
    expect(screen.getByText(/couldn.t search articles\. try again\./i)).toBeTruthy()
  })

  it('clears the results when the query drops under two characters', async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('an')
    await advance(300)
    type('a')
    await advance(0)
    expect(screen.queryByRole('button', { name: 'Another one' })).toBeNull()
  })

  it('ignores a slow earlier answer that arrives after a newer one', async () => {
    let finishFirst!: (r: Response) => void
    h.fetchMock
      .mockImplementationOnce(() => new Promise<Response>((r) => (finishFirst = r)))
      .mockImplementationOnce(() => reply([{ id: 11, question: 'Newer result' }]))
    await openPicker()
    type('ol')
    await advance(300)
    type('new')
    await advance(300)
    expect(screen.getByRole('button', { name: 'Newer result' })).toBeTruthy()
    await act(async () => {
      finishFirst({ ok: true, status: 200, json: () => Promise.resolve({ titles: [{ id: 12, question: 'Older result' }] }) } as Response)
    })
    expect(screen.queryByRole('button', { name: 'Older result' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Newer result' })).toBeTruthy()
  })

  it('reports how many articles matched', async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('an')
    await advance(300)
    expect(screen.getByText('1 matching article')).toBeTruthy()
    h.fetchMock.mockImplementation(() =>
      reply([
        { id: 10, question: 'Another one' },
        { id: 11, question: 'And another' },
        { id: 9, question: 'This very article' },
      ])
    )
    type('ano')
    await advance(300)
    expect(screen.getByText('2 matching articles')).toBeTruthy()
  })
})

describe('replacement article search: edge cases', () => {
  const chooseAnother = async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('an')
    await advance(300)
    fireEvent.click(screen.getByRole('button', { name: 'Another one' }))
  }
  const submitButton = () => screen.getAllByRole('button', { name: /^mark as superseded$/i }).at(-1) as HTMLButtonElement

  it('does not search for text that is only spaces or one character around spaces', async () => {
    await openPicker()
    type('   ')
    await advance(1000)
    type(' a ')
    await advance(1000)
    expect(h.fetchMock).not.toHaveBeenCalled()
  })

  it('searches on the trimmed text', async () => {
    await openPicker()
    type('  res  ')
    await advance(300)
    expect(titleCalls()).toEqual(['/api/kb/titles?q=res'])
  })

  it('shows "Searching…" while the request is out, then the results', async () => {
    let finish!: (r: Response) => void
    h.fetchMock.mockImplementation(() => new Promise<Response>((r) => (finish = r)))
    await openPicker()
    type('an')
    await advance(300)
    expect(screen.getByText('Searching…')).toBeTruthy()
    await act(async () => {
      finish(await reply([{ id: 10, question: 'Another one' }]))
    })
    expect(screen.queryByText('Searching…')).toBeNull()
    expect(screen.getByRole('button', { name: 'Another one' })).toBeTruthy()
  })

  it('says the search failed when the request cannot be sent at all', async () => {
    h.fetchMock.mockImplementation(() => Promise.reject(new Error('offline')))
    await openPicker()
    type('zz')
    await advance(300)
    expect(screen.getByText(/couldn.t search articles\. try again\./i)).toBeTruthy()
  })

  it('shows no results and no matching-count text after a failed search', async () => {
    h.fetchMock.mockImplementation(() => reply([], false))
    await openPicker()
    type('zz')
    await advance(300)
    expect(screen.queryByRole('list', { name: /matching articles/i })).toBeNull()
    expect(screen.queryByText(/matching article/i)).toBeNull()
  })

  it('recovers from a failed search on the next query', async () => {
    h.fetchMock
      .mockImplementationOnce(() => reply([], false))
      .mockImplementationOnce(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('zz')
    await advance(300)
    expect(screen.getByText(/couldn.t search articles/i)).toBeTruthy()
    type('an')
    await advance(300)
    expect(screen.queryByText(/couldn.t search articles/i)).toBeNull()
    expect(screen.getByRole('button', { name: 'Another one' })).toBeTruthy()
  })

  it('keeps a slow earlier failure from replacing newer results with the error', async () => {
    let failFirst!: (e: Error) => void
    h.fetchMock
      .mockImplementationOnce(() => new Promise<Response>((_, rej) => (failFirst = rej)))
      .mockImplementationOnce(() => reply([{ id: 11, question: 'Newer result' }]))
    await openPicker()
    type('ol')
    await advance(300)
    type('new')
    await advance(300)
    await act(async () => {
      failFirst(new Error('late failure'))
    })
    expect(screen.queryByText(/couldn.t search articles/i)).toBeNull()
    expect(screen.getByRole('button', { name: 'Newer result' })).toBeTruthy()
  })

  it('says only "No matching articles." when the only match is the article being replaced', async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 9, question: 'This very article' }]))
    await openPicker()
    type('th')
    await advance(300)
    expect(screen.getByText('No matching articles.')).toBeTruthy()
    expect(screen.queryByText(/1 matching article/)).toBeNull()
  })

  it('holds the submit button back again after "Change article"', async () => {
    await chooseAnother()
    expect(submitButton().disabled).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /change article/i }))
    expect(submitButton().disabled).toBe(true)
  })

  it('shows the chosen article title and no search box once chosen', async () => {
    await chooseAnother()
    expect(screen.getByText('Another one')).toBeTruthy()
    expect(screen.queryByLabelText(/search for the replacement article/i)).toBeNull()
  })

  it('starts empty when the step is cancelled and opened again', async () => {
    await chooseAnother()
    fireEvent.click(screen.getByRole('button', { name: /^cancel$/i }))
    fireEvent.click(screen.getByRole('button', { name: /^mark as superseded$/i }))
    expect((box() as HTMLInputElement).value).toBe('')
    expect(submitButton().disabled).toBe(true)
  })
})

describe('keyboard focus in the replacement picker', () => {
  it('does not move focus to the search box when the step opens', async () => {
    await openPicker()
    expect(document.activeElement).not.toBe(box())
  })

  it('moves focus to "Change article" after a result is chosen', async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('an')
    await advance(300)
    fireEvent.click(screen.getByRole('button', { name: 'Another one' }))
    expect(document.activeElement).toBe(screen.getByRole('button', { name: /change article/i }))
  })

  it('moves focus back to the search box after "Change article"', async () => {
    h.fetchMock.mockImplementation(() => reply([{ id: 10, question: 'Another one' }]))
    await openPicker()
    type('an')
    await advance(300)
    fireEvent.click(screen.getByRole('button', { name: 'Another one' }))
    fireEvent.click(screen.getByRole('button', { name: /change article/i }))
    expect(document.activeElement).toBe(box())
  })
})
