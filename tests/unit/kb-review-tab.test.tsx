// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { KBReviewItem } from '@/lib/db/queries/kb-review'

/**
 * The Review tab: what a reviewer sees for each unseen question, that edits are
 * what gets published, and how plan locks, conflicts and failures surface.
 * fetch is faked per URL/method so each test controls the queue.
 */

vi.mock('@/components/billing/locked-feature', () => ({
  LockedFeature: ({ requiredPlan, featureLabel }: { requiredPlan: string; featureLabel: string }) => (
    <div data-testid="locked">{featureLabel} needs {requiredPlan}</div>
  ),
}))

const h = vi.hoisted(() => ({ fetchMock: vi.fn() }))
vi.stubGlobal('fetch', h.fetchMock)

const item = (over: Partial<KBReviewItem> = {}): KBReviewItem => ({
  id: 1,
  source: 'widget',
  ticket_id: null,
  question: 'Do you ship to Canada?',
  answer: 'Yes, we ship to Canada.',
  confidence: null,
  occurrences: 1,
  status: 'pending',
  article_id: null,
  reviewed_at: null,
  created_at: '2026-10-01T12:00:00.000Z',
  visitor_message: null,
  context: null,
  ...over,
})

const counts = { pending: 1, approved: 0, rejected: 0 }
const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status }))

function queue(items: KBReviewItem[], patch?: () => Promise<Response>) {
  h.fetchMock.mockImplementation((url: string, init?: RequestInit) => {
    if (init?.method === 'PATCH') return patch ? patch() : json({ ok: true })
    return json({ items, counts })
  })
}

async function renderTab(onCountsChange?: (c: typeof counts) => void) {
  const { ReviewTab } = await import('@/app/(dashboard)/kb/review-tab')
  return render(<ReviewTab onCountsChange={onCountsChange} />)
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('ReviewTab', () => {
  it('shows each pending question with its source and an editable answer, and reports counts', async () => {
    queue([item({ occurrences: 4 })])
    const onCounts = vi.fn()
    await renderTab(onCounts)
    expect(await screen.findByDisplayValue('Do you ship to Canada?')).toBeTruthy()
    expect(screen.getByDisplayValue('Yes, we ship to Canada.')).toBeTruthy()
    expect(screen.getByText('AI Chat')).toBeTruthy()
    expect(screen.getByText('Asked 4 times')).toBeTruthy()
    expect(onCounts).toHaveBeenCalledWith(counts)
    expect(h.fetchMock.mock.calls[0][0]).toBe('/api/kb/review?status=pending')
  })

  it('shows the visitor words beside a rewritten follow-up question', async () => {
    queue([item({ question: 'Team plan price', visitor_message: 'and for teams?' })])
    await renderTab()
    expect(await screen.findByDisplayValue('Team plan price')).toBeTruthy()
    expect(screen.getByText('Visitor asked:')).toBeTruthy()
    expect(screen.getByText('and for teams?')).toBeTruthy()
  })

  it('shows no visitor line when the question is already the visitor own words', async () => {
    queue([item()])
    await renderTab()
    expect(await screen.findByDisplayValue('Do you ship to Canada?')).toBeTruthy()
    expect(screen.queryByText('Visitor asked:')).toBeNull()
  })

  it('flags an item with no usable answer and keeps Approve disabled until one is written', async () => {
    const user = userEvent.setup()
    queue([item({ answer: '' })])
    await renderTab()
    expect(await screen.findByText('No usable answer — write one')).toBeTruthy()
    const approve = screen.getByRole('button', { name: /approve and add/i }) as HTMLButtonElement
    expect(approve.disabled).toBe(true)
    await user.type(screen.getByLabelText(/^answer/i), 'We ship to Canada and the US.')
    expect(approve.disabled).toBe(false)
  })

  it('approves with the EDITED question and answer, then reloads the queue', async () => {
    const user = userEvent.setup()
    queue([item()])
    await renderTab()
    const answer = await screen.findByLabelText(/^answer/i)
    await user.clear(answer)
    await user.type(answer, 'We ship to Canada within 5 days.')
    await user.click(screen.getByRole('button', { name: /approve and add/i }))

    await waitFor(() => {
      const patch = h.fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
      expect(patch?.[0]).toBe('/api/kb/review/1')
      expect(JSON.parse(patch?.[1].body)).toEqual({
        action: 'approve',
        question: 'Do you ship to Canada?',
        answer: 'We ship to Canada within 5 days.',
      })
    })
    // initial load + reload after the action
    await waitFor(() => expect(h.fetchMock.mock.calls.filter(([, init]) => !init?.method).length).toBe(2))
  })

  it('rejects without sending any text', async () => {
    const user = userEvent.setup()
    queue([item()])
    await renderTab()
    await user.click(await screen.findByRole('button', { name: 'Reject' }))
    await waitFor(() => {
      const patch = h.fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
      expect(JSON.parse(patch?.[1].body)).toEqual({ action: 'reject' })
    })
  })

  it('shows the server error and keeps the item when approval fails', async () => {
    const user = userEvent.setup()
    queue([item()], () => json({ error: 'Knowledge base is full (2000 articles).' }, 400))
    await renderTab()
    await user.click(await screen.findByRole('button', { name: /approve and add/i }))
    expect((await screen.findByRole('alert')).textContent).toContain('Knowledge base is full')
    expect(screen.getByDisplayValue('Do you ship to Canada?')).toBeTruthy()
    expect(h.fetchMock.mock.calls.filter(([, init]) => !init?.method).length).toBe(1)
  })

  it('shows the message and reloads when someone else already reviewed the item', async () => {
    const user = userEvent.setup()
    queue([item()], () => json({ error: 'This item was already reviewed' }, 409))
    await renderTab()
    await user.click(await screen.findByRole('button', { name: 'Reject' }))
    expect((await screen.findByRole('alert')).textContent).toContain('already reviewed')
    await waitFor(() => expect(h.fetchMock.mock.calls.filter(([, init]) => !init?.method).length).toBe(2))
  })

  it('swaps the list when the status tab changes and offers reopen on rejected items', async () => {
    const user = userEvent.setup()
    h.fetchMock.mockImplementation((url: string) =>
      url.includes('status=rejected')
        ? json({ items: [item({ id: 9, status: 'rejected', question: 'Old question' })], counts: { pending: 0, approved: 0, rejected: 1 } })
        : json({ items: [], counts })
    )
    await renderTab()
    expect(await screen.findByText('Nothing to review right now.')).toBeTruthy()
    await user.click(screen.getByRole('tab', { name: /rejected/i }))
    expect(await screen.findByText('Old question')).toBeTruthy()
    expect(screen.getByRole('button', { name: /move back to review/i })).toBeTruthy()
  })

  it('shows an approved item as published with no actions', async () => {
    const user = userEvent.setup()
    h.fetchMock.mockImplementation((url: string) =>
      url.includes('status=approved')
        ? json({ items: [item({ status: 'approved', article_id: 3 })], counts })
        : json({ items: [], counts })
    )
    await renderTab()
    await user.click(await screen.findByRole('tab', { name: /approved/i }))
    expect(await screen.findByText('Published to the knowledge base.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /approve and add/i })).toBeNull()
  })

  it('offers "Add answer check" on an approved item that became an article', async () => {
    const user = userEvent.setup()
    h.fetchMock.mockImplementation((url: string) =>
      url.includes('status=approved')
        ? json({ items: [item({ id: 1, status: 'approved', article_id: 3, question: 'Has article' }), item({ id: 2, status: 'approved', article_id: null, question: 'No article' })], counts })
        : json({ items: [], counts })
    )
    await renderTab()
    await user.click(await screen.findByRole('tab', { name: /approved/i }))
    await screen.findByText('Has article')
    const links = screen.getAllByRole('link', { name: 'Add answer check' })
    expect(links).toHaveLength(1)
    expect(links[0].getAttribute('href')).toBe('/kb?tab=canaries&pin=3')
  })

  it('offers no pin link on a pending or rejected item, even with an article id', async () => {
    const user = userEvent.setup()
    h.fetchMock.mockImplementation((url: string) =>
      url.includes('status=rejected')
        ? json({ items: [item({ id: 9, status: 'rejected', article_id: 4, question: 'Rejected one' })], counts })
        : json({ items: [item({ article_id: 5 })], counts })
    )
    await renderTab()
    await screen.findByDisplayValue('Do you ship to Canada?')
    expect(screen.queryByRole('link', { name: 'Add answer check' })).toBeNull()
    await user.click(screen.getByRole('tab', { name: /rejected/i }))
    await screen.findByText('Rejected one')
    expect(screen.queryByRole('link', { name: 'Add answer check' })).toBeNull()
  })

  it('shows the upgrade prompt, not the queue, when the plan lacks the feature', async () => {
    h.fetchMock.mockImplementation(() => json({ error: 'nope', locked: true, requiredPlan: 'pro' }, 402))
    await renderTab()
    expect((await screen.findByTestId('locked')).textContent).toContain('needs pro')
  })

  it('shows an error when the queue cannot be loaded', async () => {
    h.fetchMock.mockImplementation(() => json({ error: 'Internal server error' }, 500))
    await renderTab()
    expect((await screen.findByRole('alert')).textContent).toContain('Internal server error')
  })

  it('marks widget items as unverified visitor text and ticket items as not', async () => {
    queue([item({ id: 1, source: 'widget' }), item({ id: 2, source: 'ticket' })])
    await renderTab()
    await screen.findAllByText('Support ticket')
    expect(screen.getAllByText('Unverified visitor-supplied text')).toHaveLength(1)
  })

  it('tells the reviewer when the queue is full', async () => {
    h.fetchMock.mockImplementation(() => json({ items: [item()], counts: { pending: 500, approved: 0, rejected: 0 }, full: true }))
    await renderTab()
    expect(await screen.findByText(/review queue is full/i)).toBeTruthy()
  })

  it('shows no full notice while there is room', async () => {
    queue([item()])
    await renderTab()
    await screen.findByText('Unverified visitor-supplied text')
    expect(screen.queryByText(/review queue is full/i)).toBeNull()
  })

  it('shows a plain notice instead of the queue for a member without access', async () => {
    h.fetchMock.mockImplementation(() => json({ error: 'You do not have permission to do that.' }, 403))
    const onCounts = vi.fn()
    await renderTab(onCounts)
    expect(await screen.findByText(/only workspace owners and admins/i)).toBeTruthy()
    expect(screen.queryByRole('tablist')).toBeNull()
    expect(onCounts).not.toHaveBeenCalled()
  })

  it('shows a removed-text message for a purged finished item, and no approve action', async () => {
    const user = userEvent.setup()
    h.fetchMock.mockImplementation((url: string) =>
      url.includes('status=rejected')
        ? json({ items: [item({ id: 5, status: 'rejected', question: '', answer: '' })], counts })
        : json({ items: [], counts })
    )
    await renderTab()
    await user.click(await screen.findByRole('tab', { name: /rejected/i }))
    expect(await screen.findByText(/text of this item has been removed/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /approve and add/i })).toBeNull()
  })

  it('does not show the removed-text message for an item that still has text', async () => {
    queue([item()])
    await renderTab()
    await screen.findByDisplayValue('Do you ship to Canada?')
    expect(screen.queryByText(/text of this item has been removed/i)).toBeNull()
  })

  it('keeps Approve disabled for a pending item with no text left', async () => {
    queue([item({ question: '', answer: '' })])
    await renderTab()
    const approve = (await screen.findByRole('button', { name: /approve and add/i })) as HTMLButtonElement
    expect(approve.disabled).toBe(true)
    expect(h.fetchMock.mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false)
  })

  it('shows no tag on a ticket item when it is the only item', async () => {
    queue([item({ id: 2, source: 'ticket' })])
    await renderTab()
    await screen.findByText('Support ticket')
    expect(screen.queryByText('Unverified visitor-supplied text')).toBeNull()
  })

  it('treats a full flag that is not exactly true as not full', async () => {
    h.fetchMock.mockImplementation(() => json({ items: [item()], counts, full: 'yes' }))
    await renderTab()
    await screen.findByDisplayValue('Do you ship to Canada?')
    expect(screen.queryByText(/review queue is full/i)).toBeNull()
  })

  it('does not show the access message to a member who can load the queue', async () => {
    queue([item()])
    await renderTab()
    await screen.findByRole('tablist')
    expect(screen.queryByText(/only workspace owners and admins/i)).toBeNull()
  })
})

describe('ReviewTab sources', () => {
  const LABELS = {
    ticket: 'Support ticket',
    widget: 'AI Chat',
    discord: 'Discord /ask',
    agent_api: 'Agent API / MCP',
  } as const
  const BADGES = {
    widget: 'Unverified visitor-supplied text',
    discord: 'Unverified text from a Discord member',
    agent_api: 'Unverified text from an API caller',
  } as const
  const sources = Object.keys(LABELS) as (keyof typeof LABELS)[]
  const card = (label: string) => screen.getByText(label).closest('li') as HTMLElement

  function queueAllSources() {
    queue(sources.map((source, i) => item({ id: i + 1, source, question: `Question from ${source}` })))
  }

  it('labels each of the four sources exactly once', async () => {
    queueAllSources()
    await renderTab()
    await screen.findByDisplayValue('Question from agent_api')
    for (const label of Object.values(LABELS)) {
      expect(screen.getAllByText(label)).toHaveLength(1)
    }
  })

  it('gives each untrusted source its own badge and the ticket item none', async () => {
    queueAllSources()
    await renderTab()
    await screen.findByDisplayValue('Question from agent_api')
    for (const [source, badge] of Object.entries(BADGES)) {
      const li = card(LABELS[source as keyof typeof BADGES])
      expect(within(li).getByDisplayValue(`Question from ${source}`)).toBeTruthy()
      // Its own badge, and none of the other sources' badges.
      for (const other of Object.values(BADGES)) {
        if (other === badge) expect(within(li).getByText(badge)).toBeTruthy()
        else expect(within(li).queryByText(other)).toBeNull()
      }
    }
    const ticket = card(LABELS.ticket)
    expect(within(ticket).getByDisplayValue('Question from ticket')).toBeTruthy()
    for (const badge of Object.values(BADGES)) {
      expect(within(ticket).queryByText(badge)).toBeNull()
    }
  })

  it.each(['discord', 'agent_api'] as const)(
    'flags an unanswered %s item, then approves it once an answer is written',
    async (source) => {
      const user = userEvent.setup()
      queue([item({ source, answer: '' })])
      await renderTab()
      const li = (await screen.findByText(LABELS[source])).closest('li') as HTMLElement
      expect(within(li).getByText('No usable answer — write one')).toBeTruthy()
      const approve = within(li).getByRole('button', { name: /approve and add/i }) as HTMLButtonElement
      expect(approve.disabled).toBe(true)
      await user.type(within(li).getByLabelText(/^answer/i), 'We ship to Canada.')
      await user.click(approve)
      await waitFor(() => {
        const patch = h.fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
        expect(patch?.[0]).toBe('/api/kb/review/1')
        expect(JSON.parse(patch?.[1].body)).toEqual({
          action: 'approve',
          question: 'Do you ship to Canada?',
          answer: 'We ship to Canada.',
        })
      })
    }
  )

  it.each(['discord', 'agent_api'] as const)('rejects a %s item without sending any text', async (source) => {
    const user = userEvent.setup()
    queue([item({ source, answer: '' })])
    await renderTab()
    await screen.findByText(LABELS[source])
    await user.click(screen.getByRole('button', { name: 'Reject' }))
    await waitFor(() => {
      const patch = h.fetchMock.mock.calls.find(([, init]) => init?.method === 'PATCH')
      expect(JSON.parse(patch?.[1].body)).toEqual({ action: 'reject' })
    })
  })
})

describe('ReviewTab reviewer context', () => {
  const field = {
    question: () => screen.getByLabelText('Question') as HTMLInputElement,
    context: () => screen.getByLabelText(/^additional context/i) as HTMLTextAreaElement,
    answer: () => screen.getByLabelText(/^answer/i) as HTMLTextAreaElement,
  }
  const button = (name: RegExp | string) => screen.getByRole('button', { name }) as HTMLButtonElement
  const draftButton = () => button('Draft answer from context')
  const saveButton = () => button('Save context')
  const approveButton = () => button(/approve and add/i)
  const restoreButton = () => screen.queryByRole('button', { name: 'Restore previous answer' })
  const bodies = () =>
    h.fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH').map(([, init]) => JSON.parse(init.body))
  const loads = () => h.fetchMock.mock.calls.filter(([, init]) => !init?.method).length

  async function open(over: Partial<KBReviewItem> = {}, patch?: () => Promise<Response>) {
    queue([item(over)], patch)
    await renderTab()
    await screen.findByLabelText(/^additional context/i)
    return userEvent.setup()
  }

  it('shows stored context, limited to the same length the server accepts', async () => {
    await open({ context: 'Stored note' })
    expect(field.context().value).toBe('Stored note')
    expect(field.context().maxLength).toBe(8000)
    expect(field.answer().maxLength).toBe(8000)
  })

  it('enables Draft only with both a question and non-blank context', async () => {
    const user = await open()
    expect(draftButton().disabled).toBe(true)
    await user.type(field.context(), '   ')
    expect(draftButton().disabled).toBe(true)
    await user.type(field.context(), 'note')
    expect(draftButton().disabled).toBe(false)
    await user.clear(field.question())
    expect(draftButton().disabled).toBe(true)
  })

  it('enables Save context only while the text differs from what is saved', async () => {
    const user = await open({ context: 'Stored' })
    expect(saveButton().disabled).toBe(true)
    await user.type(field.context(), '!')
    expect(saveButton().disabled).toBe(false)
    await user.type(field.context(), '{Backspace}')
    expect(saveButton().disabled).toBe(true)
  })

  it('saves the context without reloading the queue, then disables Save again', async () => {
    const user = await open()
    await user.type(field.context(), 'Ships Mondays.')
    await user.click(saveButton())
    await waitFor(() => expect(saveButton().disabled).toBe(true))
    expect(bodies()).toEqual([{ action: 'save_context', context: 'Ships Mondays.' }])
    expect(field.context().value).toBe('Ships Mondays.')
    expect(loads()).toBe(1)
  })

  it('can clear stored context', async () => {
    const user = await open({ context: 'Stored' })
    await user.clear(field.context())
    await user.click(saveButton())
    await waitFor(() => expect(bodies()).toEqual([{ action: 'save_context', context: '' }]))
  })

  it('fills the answer with the draft, sends the edited question, and can restore the previous answer', async () => {
    const user = await open({}, () => json({ ok: true, answer: 'Drafted answer.' }))
    await user.clear(field.question())
    await user.type(field.question(), 'Canada shipping?')
    await user.type(field.context(), 'Ships Mondays.')
    expect(restoreButton()).toBeNull()
    await user.click(draftButton())

    await waitFor(() => expect(field.answer().value).toBe('Drafted answer.'))
    expect(bodies()).toEqual([{ action: 'draft', question: 'Canada shipping?', context: 'Ships Mondays.' }])
    // The draft also saved the context, and nothing was published or reloaded.
    expect(saveButton().disabled).toBe(true)
    expect(loads()).toBe(1)

    await user.click(restoreButton()!)
    expect(field.answer().value).toBe('Yes, we ship to Canada.')
    expect(restoreButton()).toBeNull()
  })

  it('offers no restore when there was no answer to replace, and enables Approve', async () => {
    const user = await open({ answer: '' }, () => json({ ok: true, answer: 'Drafted answer.' }))
    expect(approveButton().disabled).toBe(true)
    await user.type(field.context(), 'note')
    await user.click(draftButton())
    await waitFor(() => expect(field.answer().value).toBe('Drafted answer.'))
    expect(restoreButton()).toBeNull()
    expect(approveButton().disabled).toBe(false)
  })

  it.each([
    [422, 'The context does not answer this question.'],
    [400, 'No AI provider is set up for this workspace.'],
    [429, 'Too many drafts.'],
    [502, 'Could not draft an answer. Try again.'],
  ])('shows the %i draft error and keeps everything the reviewer typed', async (status, message) => {
    const user = await open({}, () => json({ error: message }, status))
    await user.type(field.context(), 'Typed note')
    await user.type(field.answer(), ' Typed edit.')
    await user.click(draftButton())
    expect((await screen.findByRole('alert')).textContent).toBe(message)
    expect(field.context().value).toBe('Typed note')
    expect(field.answer().value).toBe('Yes, we ship to Canada. Typed edit.')
    expect(restoreButton()).toBeNull()
    expect(draftButton().disabled).toBe(false)
    expect(loads()).toBe(1)
  })

  it('sends the context on approve after a failed draft, even when reverted to the old text', async () => {
    let calls = 0
    const user = await open({ context: 'Old' }, () => (++calls === 1 ? json({ error: 'No.' }, 422) : json({ ok: true })))
    await user.type(field.context(), 'NEW')
    await user.click(draftButton())
    await screen.findByRole('alert')
    await user.type(field.context(), '{Backspace}{Backspace}{Backspace}')
    await user.click(approveButton())
    await waitFor(() => expect(bodies()).toHaveLength(2))
    expect(bodies()[1].context).toBe('Old')
  })

  it('restores one draft at a time, back to the original answer', async () => {
    let calls = 0
    const user = await open({}, () => json({ ok: true, answer: `Draft ${++calls}` }))
    await user.type(field.context(), 'note')
    await user.click(draftButton())
    await waitFor(() => expect(field.answer().value).toBe('Draft 1'))
    await user.click(draftButton())
    await waitFor(() => expect(field.answer().value).toBe('Draft 2'))
    await user.click(restoreButton()!)
    expect(field.answer().value).toBe('Draft 1')
    await user.click(restoreButton()!)
    expect(field.answer().value).toBe('Yes, we ship to Canada.')
    expect(restoreButton()).toBeNull()
  })

  it('keeps the typed context and leaves Save enabled when saving fails', async () => {
    const user = await open({}, () => json({ error: 'Internal server error' }, 500))
    await user.type(field.context(), 'Typed note')
    await user.click(saveButton())
    expect((await screen.findByRole('alert')).textContent).toContain('Internal server error')
    expect(field.context().value).toBe('Typed note')
    expect(saveButton().disabled).toBe(false)
  })

  it('keeps the typed text when the request never reaches the server', async () => {
    const user = await open({}, () => Promise.reject(new TypeError('offline')))
    await user.type(field.context(), 'Typed note')
    await user.click(draftButton())
    expect((await screen.findByRole('alert')).textContent).toContain('Check your connection')
    expect(field.context().value).toBe('Typed note')
    expect(field.answer().value).toBe('Yes, we ship to Canada.')
  })

  it.each([
    ['Draft answer from context', 'Drafting…', true],
    ['Save context', 'Saving…', false],
  ])('disables every action while "%s" is in flight', async (name, busyLabel, answerLocked) => {
    let finish!: (res: Response) => void
    const user = await open({}, () => new Promise<Response>((resolve) => { finish = resolve }))
    await user.type(field.context(), 'note')
    await user.click(button(name))

    expect(button(busyLabel).disabled).toBe(true)
    for (const b of [approveButton(), button('Reject'), screen.queryByRole('button', { name: 'Save context' }), screen.queryByRole('button', { name: 'Draft answer from context' })]) {
      if (b) expect((b as HTMLButtonElement).disabled).toBe(true)
    }
    // A draft is about to overwrite the answer, so it cannot be typed into meanwhile.
    expect(field.answer().readOnly).toBe(answerLocked)

    finish(new Response(JSON.stringify({ ok: true, answer: 'Drafted answer.' }), { status: 200 }))
    await waitFor(() => expect(approveButton().disabled).toBe(false))
    expect(field.answer().readOnly).toBe(false)
    expect(button('Reject').disabled).toBe(false)
  })

  const approveBody = { action: 'approve', question: 'Do you ship to Canada?', answer: 'Yes, we ship to Canada.' }

  it('approves without context when the stored context was not touched', async () => {
    const user = await open({ context: 'Stored' })
    await user.click(approveButton())
    await waitFor(() => expect(bodies()).toEqual([approveBody]))
  })

  it('approves with context that was edited but not saved', async () => {
    const user = await open({ context: 'Stored' })
    await user.type(field.context(), ' and more')
    await user.click(approveButton())
    await waitFor(() => expect(bodies()).toEqual([{ ...approveBody, context: 'Stored and more' }]))
  })

  it('approves with empty context when the reviewer cleared it', async () => {
    const user = await open({ context: 'Stored' })
    await user.clear(field.context())
    await user.click(approveButton())
    await waitFor(() => expect(bodies()).toEqual([{ ...approveBody, context: '' }]))
  })

  it('does not resend context that was already saved', async () => {
    const user = await open()
    await user.type(field.context(), 'note')
    await user.click(saveButton())
    await waitFor(() => expect(saveButton().disabled).toBe(true))
    await user.click(approveButton())
    await waitFor(() => expect(bodies()).toHaveLength(2))
    expect(bodies()[1]).toEqual(approveBody)
  })

  it("keeps another card's unsaved context when the queue reloads", async () => {
    const user = userEvent.setup()
    queue([item({ id: 1 }), item({ id: 2, question: 'Second question' })])
    await renderTab()
    const [first] = (await screen.findAllByLabelText(/^additional context/i)) as HTMLTextAreaElement[]
    await user.type(first, 'unsaved note')
    await user.click(screen.getAllByRole('button', { name: 'Reject' })[1])
    await waitFor(() => expect(loads()).toBe(2))
    expect((screen.getAllByLabelText(/^additional context/i)[0] as HTMLTextAreaElement).value).toBe('unsaved note')
  })

  it.each(['approved', 'rejected'] as const)('shows the context on an %s item, read-only', async (status) => {
    const user = userEvent.setup()
    h.fetchMock.mockImplementation((url: string) =>
      url.includes(`status=${status}`)
        ? json({ items: [item({ status, context: 'Kept note' })], counts })
        : json({ items: [], counts })
    )
    await renderTab()
    await user.click(await screen.findByRole('tab', { name: new RegExp(status, 'i') }))
    expect(await screen.findByText('Reviewer context')).toBeTruthy()
    expect(screen.getByText('Kept note')).toBeTruthy()
    expect(screen.queryByLabelText(/^additional context/i)).toBeNull()
  })

  it('shows no context section on a finished item that has none', async () => {
    const user = userEvent.setup()
    h.fetchMock.mockImplementation((url: string) =>
      url.includes('status=approved')
        ? json({ items: [item({ status: 'approved' })], counts })
        : json({ items: [], counts })
    )
    await renderTab()
    await user.click(await screen.findByRole('tab', { name: /approved/i }))
    await screen.findByText('Published to the knowledge base.')
    expect(screen.queryByText('Reviewer context')).toBeNull()
  })
})
