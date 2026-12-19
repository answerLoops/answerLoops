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
