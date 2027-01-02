// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AIDraftPanel } from '@/components/tickets/ai-draft-panel'

vi.mock('@/lib/actions/tickets', () => ({
  updateAIDraftAction: vi.fn(async (): Promise<unknown> => null),
}))
vi.mock('@/lib/actions/self-host-prompt', () => ({
  dismissPromptAction: vi.fn(async () => ({ ok: true })),
}))

beforeEach(() => {
  vi.clearAllMocks()
})

// userEvent.setup() installs its own navigator.clipboard stub, so the fake must
// be planted after setup() to win.
function withClipboard() {
  const writeText = vi.fn().mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  return writeText
}

describe('AIDraftPanel — Copy draft button', () => {
  it('copies the draft text to the clipboard when clicked', async () => {
    const user = userEvent.setup()
    const writeText = withClipboard()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" />)

    await user.click(screen.getByRole('button', { name: /copy draft/i }))

    expect(writeText).toHaveBeenCalledWith('The AI answer')
  })

  it('flips the button label to "Copied" after a copy', async () => {
    const user = userEvent.setup()
    withClipboard()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" />)

    await user.click(screen.getByRole('button', { name: /copy draft/i }))

    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy()
  })

  it('renders the Copy draft button even when status is "approved" (Approve/Edit/Dismiss hidden)', async () => {
    withClipboard()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="approved" />)

    expect(screen.getByRole('button', { name: /copy draft/i })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^approve$/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /^dismiss$/i })).toBeNull()
  })

  it('copies the edited text when the draft is being edited', async () => {
    const user = userEvent.setup()
    const writeText = withClipboard()
    render(<AIDraftPanel ticketId={1} draft="original" status="posted" />)

    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    const textarea = screen.getByRole('textbox')
    await user.clear(textarea)
    await user.type(textarea, 'my edited answer')

    await user.click(screen.getByRole('button', { name: /copy draft/i }))

    expect(writeText).toHaveBeenCalledWith('my edited answer')
  })
})

// answerLoops replies in Circle, so a Circle draft reads like every other
// platform's: approving or editing posts it as a comment on the Circle post.
describe('AIDraftPanel — Circle wording', () => {
  it('offers to save and post the edited answer to Circle', async () => {
    const user = userEvent.setup()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" sourcePlatform="circle" />)

    await user.click(screen.getByRole('button', { name: /^edit$/i }))

    expect(screen.getByRole('button', { name: 'Save & post to Circle' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Save answer' })).toBeNull()
  })

  it('says a posted Circle draft was posted, with no copy-by-hand wording', () => {
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" sourcePlatform="circle" />)

    expect(screen.getByText(/posted to circle/i)).toBeTruthy()
    expect(screen.queryByText(/by hand/i)).toBeNull()
  })

  it('keeps the post wording for other platforms', async () => {
    const user = userEvent.setup()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" sourcePlatform="slack" />)

    expect(screen.getByText(/posted to slack/i)).toBeTruthy()
    await user.click(screen.getByRole('button', { name: /^edit$/i }))
    expect(screen.getByRole('button', { name: 'Save & post to Slack' })).toBeTruthy()
  })
})

// After approving, the action may return `prompt` (self-hosted installs,
// owners and admins, the org's first approved answer). The panel then shows
// the star prompt as a toast; otherwise nothing of it appears.
describe('AIDraftPanel — first-answer star prompt', () => {
  it('shows the star prompt toast when the approval returns one', async () => {
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    vi.mocked(updateAIDraftAction).mockResolvedValueOnce({ prompt: 'first_answer' })
    const user = userEvent.setup()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" />)

    expect(screen.queryByRole('status', { name: /star answerloops/i })).toBeNull()
    await user.click(screen.getByRole('button', { name: /^approve$/i }))

    const prompt = await screen.findByRole('status', { name: /star answerloops/i })
    expect(prompt.textContent).toMatch(/first AI answer/)
    expect(screen.getByRole('link', { name: /star on github/i }).getAttribute('href')).toBe('/go/star?m=first_answer')
  })

  it('shows nothing when the approval returns no prompt', async () => {
    const user = userEvent.setup()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" />)
    await user.click(screen.getByRole('button', { name: /^approve$/i }))
    expect(screen.queryByRole('status', { name: /star answerloops/i })).toBeNull()
    expect(screen.queryByRole('link', { name: /star on github/i })).toBeNull()
  })
})

// When a teammate already approved or dismissed the draft, the action refuses
// instead of sending a second reply; the person on the stale screen has to be
// told why nothing happened.
describe('AIDraftPanel — a draft a teammate already handled', () => {
  it('shows the refusal under the draft when Approve is clicked on a stale screen', async () => {
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    vi.mocked(updateAIDraftAction).mockResolvedValueOnce({
      error: 'A teammate already handled this draft. Refresh to see the latest.',
    })
    const user = userEvent.setup()
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="posted" />)

    expect(screen.queryByText(/already handled/i)).toBeNull()
    await user.click(screen.getByRole('button', { name: /^approve$/i }))

    expect((await screen.findByText(/already handled this draft/i)).textContent).toMatch(/refresh/i)
    expect(screen.getByText('The AI answer')).toBeTruthy()
  })
})

describe('AIDraftPanel — a reply that is being sent, or was never confirmed', () => {
  const noReviewButtons = () => {
    for (const name of ['Approve', 'Edit', 'Dismiss']) expect(screen.queryByRole('button', { name })).toBeNull()
  }

  it('offers nothing to act on while the reply is being sent', () => {
    render(<AIDraftPanel ticketId={1} draft="The AI answer" status="sending" sourcePlatform="slack" />)

    expect(screen.getByText(/Sending to Slack/)).toBeTruthy()
    noReviewButtons()
    expect(screen.queryByRole('button', { name: 'Post it again' })).toBeNull()
  })

  it('warns that it may already be posted, links to the conversation, and offers the two ways out', () => {
    render(
      <AIDraftPanel ticketId={1} draft="The AI answer" status="unconfirmed" sourcePlatform="discourse" conversationHref="https://forum.example.com/t/9" />
    )

    expect(screen.getByText(/couldn't confirm this reply reached Discourse/)).toBeTruthy()
    expect(screen.getByRole('link', { name: /check the conversation/i }).getAttribute('href')).toBe('https://forum.example.com/t/9')
    noReviewButtons()
  })

  it('says a queued reply waits for a moderator, and never offers to send it again', async () => {
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    render(<AIDraftPanel ticketId={7} draft="The AI answer" status="queued" sourcePlatform="discourse" conversationHref="https://forum.example.com/t/9" />)

    expect(screen.getByText(/Discourse is holding this reply until a moderator approves it/)).toBeTruthy()
    noReviewButtons()
    expect(screen.queryByRole('button', { name: 'Post it again' })).toBeNull()
    await userEvent.setup().click(screen.getByRole('button', { name: 'It was approved' }))
    expect(Object.fromEntries(vi.mocked(updateAIDraftAction).mock.calls[0][1])).toMatchObject({ ticketId: '7', action: 'confirm_approved' })
  })

  it.each([
    ['It was posted', 'confirm_posted'],
    ['Post it again', 'post_again'],
  ])('%s submits its own action', async (name, action) => {
    const { updateAIDraftAction } = await import('@/lib/actions/tickets')
    render(<AIDraftPanel ticketId={7} draft="The AI answer" status="unconfirmed" />)

    await userEvent.setup().click(screen.getByRole('button', { name }))

    const sent = vi.mocked(updateAIDraftAction).mock.calls[0][1]
    expect(Object.fromEntries(sent)).toMatchObject({ ticketId: '7', action })
  })
})
