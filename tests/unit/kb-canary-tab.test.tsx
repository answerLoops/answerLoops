// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Canary } from '@/app/(dashboard)/kb/canary-tab'

/**
 * The Canary questions tab: loading and failure, the empty state for owners
 * vs members, what each result looks like, the failing count reported to the
 * page, add/edit/delete, Check now, polling while a run is in progress, and
 * the per-workspace cap. fetch is faked per URL/method.
 */

const h = vi.hoisted(() => ({ fetchMock: vi.fn() }))
vi.stubGlobal('fetch', h.fetchMock)

type Result = NonNullable<Canary['lastResult']>
type Run = {
  id: number
  trigger: 'sync' | 'embedding_change' | 'manual'
  status: 'running' | 'completed' | 'skipped' | 'failed'
  skipReason: string | null
  total: number
  passed: number
  failed: number
  errored: number
  startedAt: string
  finishedAt: string | null
}

const result = (over: Partial<Result> = {}): Result => ({
  runId: 1,
  outcome: 'pass',
  missing: [],
  stale: [],
  articleIds: [7],
  checkedAt: '2026-11-20T10:00:00.000Z',
  editedSince: false,
  ...over,
})

const canary = (over: Partial<Canary> = {}): Canary => ({
  id: 1,
  question: 'How long do refunds take?',
  mustInclude: ['14 days'],
  mustNotInclude: [],
  note: null,
  lastResult: null,
  ...over,
})

const run = (over: Partial<Run> = {}): Run => ({
  id: 1,
  trigger: 'sync',
  status: 'completed',
  skipReason: null,
  total: 1,
  passed: 1,
  failed: 0,
  errored: 0,
  startedAt: '2026-11-20T10:00:00.000Z',
  finishedAt: '2026-11-20T10:01:00.000Z',
  ...over,
})

interface Body {
  canaries: Canary[]
  latestRun: Run | null
  articles: Record<string, string>
  limit: number
  canManage: boolean
}
const body = (over: Partial<Body> = {}): Body => ({
  canaries: [],
  latestRun: null,
  articles: { '7': 'Refund policy' },
  limit: 25,
  canManage: true,
  ...over,
})

const json = (b: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(b), { status }))

type Handler = (url: string, init?: RequestInit) => Promise<Response> | undefined

/** Route fetch: GET /api/kb/canaries returns `list()` (called each time); `other` handles the rest. */
function serve(list: () => Body | Promise<Response>, other: Handler = () => undefined) {
  h.fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (url === '/api/kb/canaries' && method === 'GET') {
      const v = list()
      return v instanceof Promise ? v : json(v)
    }
    return other(url, init) ?? json({ ok: true })
  })
}

const calls = (method: string, url: string) =>
  h.fetchMock.mock.calls.filter(([u, init]) => u === url && ((init as RequestInit | undefined)?.method ?? 'GET') === method)
const getCount = () => calls('GET', '/api/kb/canaries').length

async function renderTab(onCountsChange?: (c: { failing: number }) => void) {
  const { CanaryTab } = await import('@/app/(dashboard)/kb/canary-tab')
  return render(<CanaryTab onCountsChange={onCountsChange} />)
}

const row = (question: string) => screen.getByText(question).closest('li') as HTMLElement

beforeEach(() => {
  cleanup()
  vi.clearAllMocks()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('isFailing', () => {
  it('counts fail and error, but not pass, unchecked or edited-since', async () => {
    const { isFailing } = await import('@/app/(dashboard)/kb/canary-tab')
    expect(isFailing(canary())).toBe(false)
    expect(isFailing(canary({ lastResult: result({ outcome: 'pass' }) }))).toBe(false)
    expect(isFailing(canary({ lastResult: result({ outcome: 'fail' }) }))).toBe(true)
    expect(isFailing(canary({ lastResult: result({ outcome: 'error' }) }))).toBe(true)
    expect(isFailing(canary({ lastResult: result({ outcome: 'fail', editedSince: true }) }))).toBe(false)
    expect(isFailing(canary({ lastResult: result({ outcome: 'error', editedSince: true }) }))).toBe(false)
  })
})

describe('CanaryTab: loading', () => {
  it('shows Loading, then an alert when the list cannot be loaded', async () => {
    let fail!: () => void
    serve(() => new Promise<Response>((resolve) => { fail = () => resolve(new Response('{}', { status: 500 })) }))
    await renderTab()
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    act(() => fail())
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load canary questions/i)
  })

  it('shows the alert when the request throws', async () => {
    serve(() => Promise.reject(new TypeError('Failed to fetch')))
    await renderTab()
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not load canary questions/i)
  })
})

describe('CanaryTab: empty state', () => {
  it('lets an owner add the first question, which opens the form', async () => {
    serve(() => body())
    await renderTab()
    expect(await screen.findByText('No canary questions yet')).toBeInTheDocument()
    expect(screen.queryByText(/owners and admins can add/i)).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add your first question' }))
    expect(screen.getByLabelText('Question')).toBeInTheDocument()
    expect(screen.queryByText('No canary questions yet')).toBeNull()
  })

  it('tells a member who can add questions, with no add button', async () => {
    serve(() => body({ canManage: false }))
    await renderTab()
    expect(await screen.findByText('Owners and admins can add canary questions.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /add/i })).toBeNull()
  })
})

describe('CanaryTab: results', () => {
  it('shows a badge for each state', async () => {
    serve(() =>
      body({
        canaries: [
          canary({ id: 1, question: 'Q unchecked' }),
          canary({ id: 2, question: 'Q pass', lastResult: result({ outcome: 'pass' }) }),
          canary({ id: 3, question: 'Q fail', lastResult: result({ outcome: 'fail', missing: ['14 days'] }) }),
          canary({ id: 4, question: 'Q error', lastResult: result({ outcome: 'error' }) }),
          canary({ id: 5, question: 'Q edited', lastResult: result({ outcome: 'fail', missing: ['hidden phrase'], editedSince: true }) }),
        ],
      })
    )
    await renderTab()
    await screen.findByText('Q unchecked')
    expect(within(row('Q unchecked')).getByText('Not checked yet')).toBeInTheDocument()
    expect(within(row('Q pass')).getByText('Passing')).toBeInTheDocument()
    expect(within(row('Q fail')).getByText('Failing')).toBeInTheDocument()
    expect(within(row('Q error')).getByText("Couldn't check")).toBeInTheDocument()
    expect(within(row('Q error')).getByText(/couldn't be checked on the last run/i)).toBeInTheDocument()
    const edited = within(row('Q edited'))
    expect(edited.getByText('Edited since last check')).toBeInTheDocument()
    expect(edited.queryByText('Failing')).toBeNull()
    expect(edited.queryByText(/hidden phrase/)).toBeNull()
    expect(edited.queryByText(/Missing:/)).toBeNull()
    expect(within(row('Q pass')).queryByText(/Missing:/)).toBeNull()
  })

  it('names missing phrases that the found articles lack', async () => {
    serve(() =>
      body({ canaries: [canary({ lastResult: result({ outcome: 'fail', missing: ['14 days', 'full refund'], articleIds: [7] }) })] })
    )
    await renderTab()
    const items = await screen.findAllByText(/Missing:/)
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('Missing: “14 days” is not in any of the articles the assistant would use.')
    expect(items[1]).toHaveTextContent('“full refund”')
    expect(screen.queryByText(/No published article came up/)).toBeNull()
  })

  it('says no article came up when the search found nothing', async () => {
    serve(() => body({ canaries: [canary({ lastResult: result({ outcome: 'fail', missing: ['14 days'], articleIds: [] }) })] }))
    await renderTab()
    expect(await screen.findByText(/No published article came up for this question/)).toBeInTheDocument()
    const missing = screen.getByText(/Missing:/)
    expect(missing).toHaveTextContent('Missing: “14 days”')
    expect(missing).not.toHaveTextContent('is not in any of the articles')
  })

  it('links a stale phrase to the article that still has it, or says it was removed', async () => {
    serve(() =>
      body({
        canaries: [
          canary({
            lastResult: result({
              outcome: 'fail',
              stale: [
                { phrase: '30 days', articleId: 7 },
                { phrase: 'store credit', articleId: 99 },
              ],
            }),
          }),
        ],
      })
    )
    await renderTab()
    const link = await screen.findByRole('link', { name: 'Refund policy' })
    expect(link).toHaveAttribute('href', '/kb#article-7')
    expect(link.closest('li')).toHaveTextContent('Still says “30 days” in Refund policy.')
    const removed = screen.getByText('an article that has since been removed')
    expect(removed.closest('li')).toHaveTextContent('Still says “store credit” in an article that has since been removed.')
    expect(screen.getAllByRole('link')).toHaveLength(1)
    expect(screen.queryByText(/No published article came up/)).toBeNull()
  })

  it('reports the failing count: fail and error count, pass and edited-since do not', async () => {
    serve(() =>
      body({
        canaries: [
          canary({ id: 1, question: 'a', lastResult: result({ outcome: 'fail', missing: ['x'] }) }),
          canary({ id: 2, question: 'b', lastResult: result({ outcome: 'error' }) }),
          canary({ id: 3, question: 'c', lastResult: result({ outcome: 'pass' }) }),
          canary({ id: 4, question: 'd', lastResult: result({ outcome: 'fail', editedSince: true }) }),
          canary({ id: 5, question: 'e' }),
        ],
      })
    )
    const onCounts = vi.fn()
    await renderTab(onCounts)
    await waitFor(() => expect(onCounts).toHaveBeenCalledWith({ failing: 2 }))
  })
})

describe('CanaryTab: run summary', () => {
  it.each([
    ['all passed', run({ trigger: 'sync', total: 3, passed: 3 }), /^Last checked after a sync, .+: all 3 passed\.$/],
    ['some did not pass', run({ trigger: 'manual', total: 4, passed: 1, failed: 2, errored: 1 }), /^Last checked on request, .+: 3 of 4 did not pass\.$/],
    ['skipped', run({ trigger: 'embedding_change', status: 'skipped', skipReason: 'no published articles' }), /^Last check after an embedding change was skipped \(.+\): no published articles$/],
    ['skipped without a reason', run({ status: 'skipped', skipReason: null }), /was skipped \(.+\): no reason given$/],
    ['failed', run({ status: 'failed' }), /^Last check after a sync did not finish \(.+\)\. Run it again\.$/],
  ])('describes a run where %s', async (_label, latestRun, sentence) => {
    serve(() => body({ canaries: [canary()], latestRun }))
    await renderTab()
    expect(await screen.findByText(sentence)).toBeInTheDocument()
  })

  it('shows no summary before the first run', async () => {
    serve(() => body({ canaries: [canary()] }))
    await renderTab()
    await screen.findByText('How long do refunds take?')
    expect(screen.queryByText(/Last check/)).toBeNull()
  })
})

describe('CanaryTab: adding', () => {
  it('posts the trimmed phrases one per line, drops blank lines, and reloads', async () => {
    let list = body({ canaries: [canary({ id: 1, question: 'Existing' })] })
    serve(() => list, (url, init) => {
      if (url === '/api/kb/canaries' && init?.method === 'POST') {
        list = body({ canaries: [canary({ id: 1, question: 'Existing' }), canary({ id: 2, question: 'New one?' })] })
        return json({ ok: true }, 201)
      }
    })
    await renderTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add question' }))
    // The header button is disabled while the form is open; the form has its own submit.
    expect(screen.getAllByRole('button', { name: 'Add question' })[0]).toBeDisabled()
    await user.type(screen.getByLabelText('Question'), 'New one?')
    await user.type(screen.getByLabelText('Must include'), '  14 days  {Enter}{Enter}   {Enter}full refund')
    await user.type(screen.getByLabelText('Must not include (optional)'), '30 days{Enter}')
    await user.type(screen.getByLabelText('Note (optional)'), 'Changed in March')
    const form = screen.getByLabelText('Question').closest('form') as HTMLElement
    await user.click(within(form).getByRole('button', { name: 'Add question' }))

    await screen.findByText('New one?')
    const [, init] = calls('POST', '/api/kb/canaries')[0]
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      question: 'New one?',
      mustInclude: ['14 days', 'full refund'],
      mustNotInclude: ['30 days'],
      note: 'Changed in March',
    })
    expect(screen.queryByLabelText('Question')).toBeNull()
    expect(getCount()).toBe(2)
  })

  it("keeps the form open and shows the server's message on a 400", async () => {
    serve(() => body(), (url, init) => {
      if (url === '/api/kb/canaries' && init?.method === 'POST') return json({ error: 'Add at least one phrase the answer must include.' }, 400)
    })
    await renderTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add your first question' }))
    await user.type(screen.getByLabelText('Question'), 'Q?')
    await user.click(screen.getByRole('button', { name: 'Add question' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Add at least one phrase the answer must include.')
    expect(screen.getByLabelText('Question')).toHaveValue('Q?')
    expect(getCount()).toBe(1)
  })

  it('closes the form on Cancel without saving', async () => {
    serve(() => body())
    await renderTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Add your first question' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByLabelText('Question')).toBeNull()
    expect(screen.getByText('No canary questions yet')).toBeInTheDocument()
    expect(calls('POST', '/api/kb/canaries')).toHaveLength(0)
  })
})

describe('CanaryTab: editing and deleting', () => {
  const existing = canary({ id: 3, question: 'How long do refunds take?', mustInclude: ['14 days', 'full refund'], mustNotInclude: ['30 days'], note: 'March change' })

  it('prefills the form and PATCHes the canary', async () => {
    serve(() => body({ canaries: [existing] }))
    await renderTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Edit canary question: How long do refunds take?' }))
    expect(screen.getByLabelText('Question')).toHaveValue('How long do refunds take?')
    expect(screen.getByLabelText('Must include')).toHaveValue('14 days\nfull refund')
    expect(screen.getByLabelText('Must not include (optional)')).toHaveValue('30 days')
    expect(screen.getByLabelText('Note (optional)')).toHaveValue('March change')
    await user.clear(screen.getByLabelText('Question'))
    await user.type(screen.getByLabelText('Question'), 'How fast are refunds?')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))

    await waitFor(() => expect(screen.queryByLabelText('Question')).toBeNull())
    const [, init] = calls('PATCH', '/api/kb/canaries/3')[0]
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      question: 'How fast are refunds?',
      mustInclude: ['14 days', 'full refund'],
      mustNotInclude: ['30 days'],
      note: 'March change',
    })
    expect(getCount()).toBe(2)
  })

  it('asks before deleting: Keep cancels, Delete sends DELETE and reloads', async () => {
    let list = body({ canaries: [existing] })
    serve(() => list, (url, init) => {
      if (url === '/api/kb/canaries/3' && init?.method === 'DELETE') {
        list = body()
        return json({ ok: true })
      }
    })
    await renderTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Delete canary question: How long do refunds take?' }))
    expect(calls('DELETE', '/api/kb/canaries/3')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Keep' }))
    expect(screen.getByRole('button', { name: 'Delete canary question: How long do refunds take?' })).toBeInTheDocument()
    expect(calls('DELETE', '/api/kb/canaries/3')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: 'Delete canary question: How long do refunds take?' }))
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('No canary questions yet')).toBeInTheDocument()
    expect(calls('DELETE', '/api/kb/canaries/3')).toHaveLength(1)
  })

  it('says so when a delete fails', async () => {
    serve(() => body({ canaries: [existing] }), (url, init) => {
      if (init?.method === 'DELETE') return json({ error: 'nope' }, 500)
    })
    await renderTab()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: /^Delete canary question/ }))
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    expect(await screen.findByText('Could not delete the canary question.')).toBeInTheDocument()
  })
})

describe('CanaryTab: Check now', () => {
  it('posts to run and reloads', async () => {
    serve(() => body({ canaries: [canary()] }), (url) => {
      if (url === '/api/kb/canaries/run') return json({ ran: true })
    })
    await renderTab()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Check now' }))
    await waitFor(() => expect(getCount()).toBe(2))
    expect(calls('POST', '/api/kb/canaries/run')).toHaveLength(1)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('says a check is already running when the server did not start one', async () => {
    serve(() => body({ canaries: [canary()] }), (url) => {
      if (url === '/api/kb/canaries/run') return json({ ran: false })
    })
    await renderTab()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Check now' }))
    expect(await screen.findByText(/A check is already running/)).toBeInTheDocument()
  })

  it("shows the server's message when it refuses (429)", async () => {
    serve(() => body({ canaries: [canary()] }), (url) => {
      if (url === '/api/kb/canaries/run') return json({ error: 'You can check again in a few minutes.' }, 429)
    })
    await renderTab()
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Check now' }))
    expect(await screen.findByText('You can check again in a few minutes.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Check now' })).toBeEnabled()
  })

  it('is disabled while a run is in progress, and polls until it completes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    let list = body({ canaries: [canary()], latestRun: run({ status: 'running', finishedAt: null }) })
    serve(() => list)
    await renderTab()
    const button = await screen.findByRole('button', { name: 'Checking…' })
    expect(button).toBeDisabled()
    expect(screen.getByText('Checking canary questions…')).toBeInTheDocument()
    expect(getCount()).toBe(1)

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    await waitFor(() => expect(getCount()).toBe(2))

    list = body({ canaries: [canary({ lastResult: result() })], latestRun: run() })
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000) })
    expect(await screen.findByRole('button', { name: 'Check now' })).toBeEnabled()
    expect(screen.getByText('Passing')).toBeInTheDocument()
    const settled = getCount()

    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(getCount()).toBe(settled)
  })

  it('does not poll when no run is in progress', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    serve(() => body({ canaries: [canary()], latestRun: run() }))
    await renderTab()
    await screen.findByRole('button', { name: 'Check now' })
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000) })
    expect(getCount()).toBe(1)
  })
})

describe('CanaryTab: cap and permissions', () => {
  it('disables Add and explains the cap when the workspace is full', async () => {
    serve(() => body({ canaries: [canary({ id: 1, question: 'a' }), canary({ id: 2, question: 'b' })], limit: 2 }))
    await renderTab()
    expect(await screen.findByRole('button', { name: 'Add question' })).toBeDisabled()
    expect(screen.getByText('You have 2 canary questions, the most a workspace can keep. Delete one to add another.')).toBeInTheDocument()
  })

  it('does not show the cap message below the cap', async () => {
    serve(() => body({ canaries: [canary()], limit: 2 }))
    await renderTab()
    expect(await screen.findByRole('button', { name: 'Add question' })).toBeEnabled()
    expect(screen.queryByText(/the most a workspace can keep/)).toBeNull()
  })

  it('shows a member the results but no Edit, Delete, Check now, Add or cap message', async () => {
    serve(() =>
      body({
        canManage: false,
        limit: 1,
        canaries: [canary({ lastResult: result({ outcome: 'fail', missing: ['14 days'] }) })],
        latestRun: run({ failed: 1, passed: 0 }),
      })
    )
    await renderTab()
    expect(await screen.findByText('Failing')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.queryByText(/the most a workspace can keep/)).toBeNull()
  })
})
