// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { SelfHostPrompt } from '@/components/self-host-prompt/self-host-prompt'

// The self-hosted prompt (components/self-host-prompt/self-host-prompt.tsx),
// in its star and feedback forms: every choice hides it at once, and "Not now"
// / "Don't ask again" are recorded on the server for the signed-in person.

const dismissPromptAction = vi.hoisted(() => vi.fn(async (_m: string, _k: string): Promise<unknown> => ({ ok: true })))
vi.mock('@/lib/actions/self-host-prompt', () => ({ dismissPromptAction }))

beforeEach(() => {
  vi.clearAllMocks()
})

const starPrompt = () => screen.queryByLabelText(/star answerloops on github/i)
const feedbackPrompt = () => screen.queryByLabelText(/share feedback on answerloops/i)

describe('SelfHostPrompt: star', () => {
  it('renders the 25 card with the tracked star link, opening in a new tab', () => {
    render(<SelfHostPrompt moment="milestone_25" variant="card" />)
    expect(starPrompt()).not.toBeNull()
    expect(screen.getByText('25 questions answered by AI')).toBeTruthy()
    const link = screen.getByRole('link', { name: /star on github/i })
    expect(link.getAttribute('href')).toBe('/go/star?m=milestone_25')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toContain('noopener')
  })

  it('shows the star count when there is one', () => {
    render(<SelfHostPrompt moment="milestone_25" variant="card" starCount={2048} />)
    expect(screen.getByRole('link', { name: /star on github/i }).textContent).toContain('2,048 stars')
  })

  it.each([null, undefined])('leaves the count out when it is %s', (starCount) => {
    render(<SelfHostPrompt moment="milestone_25" variant="card" starCount={starCount} />)
    expect(screen.getByRole('link', { name: /star on github/i }).textContent).not.toMatch(/\d/)
  })

  it('"Not now" hides it and records a snooze for that moment', async () => {
    const user = userEvent.setup()
    render(<SelfHostPrompt moment="milestone_25" variant="card" />)
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(starPrompt()).toBeNull()
    expect(dismissPromptAction).toHaveBeenCalledExactlyOnceWith('milestone_25', 'snooze')
  })

  it('"Don\'t ask again" hides it and records a permanent dismissal', async () => {
    const user = userEvent.setup()
    render(<SelfHostPrompt moment="first_answer" variant="toast" />)
    await user.click(screen.getByRole('button', { name: "Don't ask again" }))
    expect(starPrompt()).toBeNull()
    expect(dismissPromptAction).toHaveBeenCalledExactlyOnceWith('first_answer', 'forever')
  })

  it('following the link hides it without a dismissal (the redirect records the click)', async () => {
    const user = userEvent.setup()
    render(<SelfHostPrompt moment="milestone_25" variant="card" />)
    const link = screen.getByRole('link', { name: /star on github/i })
    // Keep happy-dom from trying to open the new tab.
    link.addEventListener('click', (e) => e.preventDefault())
    await user.click(link)
    expect(starPrompt()).toBeNull()
    expect(dismissPromptAction).not.toHaveBeenCalled()
  })

  it('stays hidden even if saving the answer fails', async () => {
    dismissPromptAction.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    render(<SelfHostPrompt moment="milestone_25" variant="card" />)
    await user.click(screen.getByRole('button', { name: 'Not now' }))
    expect(starPrompt()).toBeNull()
  })
})

describe('SelfHostPrompt: feedback', () => {
  it('renders the 50 card with the tracked feedback link and no star count', () => {
    render(<SelfHostPrompt moment="milestone_50" variant="card" starCount={999} />)
    expect(feedbackPrompt()).not.toBeNull()
    expect(starPrompt()).toBeNull()
    expect(screen.getByText('50 questions answered by AI')).toBeTruthy()
    expect(screen.getByText(/what’s working and what isn’t/)).toBeTruthy()
    const link = screen.getByRole('link', { name: 'Share feedback' })
    expect(link.getAttribute('href')).toBe('/go/feedback?m=milestone_50')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.textContent).not.toMatch(/\d/)
  })

  it.each([
    ['Not now', 'snooze'],
    ["Don't ask again", 'forever'],
  ])('"%s" hides it and records %s for the feedback moment', async (name, kind) => {
    const user = userEvent.setup()
    render(<SelfHostPrompt moment="milestone_50" variant="card" />)
    await user.click(screen.getByRole('button', { name }))
    expect(feedbackPrompt()).toBeNull()
    expect(dismissPromptAction).toHaveBeenCalledExactlyOnceWith('milestone_50', kind)
  })

  it('following the link hides it', async () => {
    const user = userEvent.setup()
    render(<SelfHostPrompt moment="milestone_50" variant="card" />)
    const link = screen.getByRole('link', { name: 'Share feedback' })
    link.addEventListener('click', (e) => e.preventDefault())
    await user.click(link)
    expect(feedbackPrompt()).toBeNull()
  })
})

describe('SelfHostPrompt: layout', () => {
  it('floats as a toast with a polite status role, and sits in the page as a card', () => {
    const { unmount } = render(<SelfHostPrompt moment="first_answer" variant="toast" />)
    expect(screen.getByRole('status').className).toMatch(/\bfixed\b/)
    unmount()
    render(<SelfHostPrompt moment="milestone_25" variant="card" />)
    expect(screen.getByRole('region').className).not.toMatch(/\bfixed\b/)
  })

  it('uses no fixed pixel widths that would overflow a phone screen', () => {
    const { container } = render(<SelfHostPrompt moment="first_answer" variant="toast" />)
    const classes = Array.from(container.querySelectorAll('*')).map((el) => el.getAttribute('class') ?? '').join(' ')
    expect(classes).not.toMatch(/(^|\s)w-\[\d+px\]/)
    // The toast spans the screen with a margin on phones and takes a fixed width only from sm up.
    expect(classes).toMatch(/inset-x-4/)
    expect(classes).toMatch(/sm:w-96/)
    expect(classes).toMatch(/flex-wrap/)
  })
})
