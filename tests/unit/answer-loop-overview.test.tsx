// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { AnswerLoopOverview } from '@/components/marketing/answer-loop-overview'
import { MARKETED_CHANNELS } from '@/lib/marketing/channels'

let preference: MediaQueryList

function advance(milliseconds: number) {
  act(() => vi.advanceTimersByTime(milliseconds))
}

function stepStates() {
  return [...document.querySelectorAll<HTMLElement>('.loop-step')].map(
    (step) => step.dataset.state,
  )
}

function returnState() {
  return document.querySelector<HTMLElement>('.loop-return')?.dataset.state
}

function examplesShown() {
  return [...document.querySelectorAll<HTMLElement>('.loop-example')].map(
    (example) => example.dataset.shown,
  )
}

function pressedRun() {
  return screen
    .getAllByRole('button', { pressed: true })
    .map((button) => button.textContent)
}

// The next timer is only scheduled after React re-renders, so advance one
// step at a time.
function steps(count: number) {
  for (let index = 0; index < count; index += 1) advance(2000)
}

// One full pass: four steps, then the loop stage.
function finishRun() {
  steps(4)
  advance(2600)
}

// The diagram opens paused on its last step; motion starts on play.
function play() {
  fireEvent.click(screen.getByRole('button', { name: 'Play diagram animation' }))
}

function setReducedMotion(matches: boolean) {
  Object.defineProperty(preference, 'matches', {
    value: matches,
    configurable: true,
  })
  act(() => preference.dispatchEvent(new Event('change')))
}

beforeEach(() => {
  vi.useFakeTimers()
  preference = Object.assign(new EventTarget(), {
    matches: false,
    media: '(prefers-reduced-motion: reduce)',
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }) as unknown as MediaQueryList
  vi.spyOn(window, 'matchMedia').mockReturnValue(preference)
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('answer loop overview', () => {
  it('shows the four steps, the return arrow, and every marketed channel', () => {
    render(<AnswerLoopOverview />)

    expect(
      screen.getByRole('heading', { name: 'Every interaction makes your community stronger' }),
    ).toBeVisible()
    for (const title of [
      'Ask in the community',
      'Get an answer from your guides',
      'See the sources',
      'Get help and move forward',
    ]) {
      expect(screen.getByRole('heading', { name: title })).toBeVisible()
    }
    expect(screen.getByText('Turn useful answers into guides for future questions')).toBeVisible()
    // Channels are shown as labels, not links, so the hero's only actions are
    // the trial button and the example picker.
    for (const { name } of MARKETED_CHANNELS) {
      expect(screen.getByText(name)).toBeVisible()
    }
    expect(screen.queryAllByRole('link')).toHaveLength(0)
    expect(document.getElementById('integrations')).not.toBeNull()
    expect(screen.getByRole('group', { name: 'Supported channels' })).toHaveAttribute('id', 'integrations')
  })

  it('opens paused on the last step, with the whole example shown and the reply card and loop highlighted', () => {
    render(<AnswerLoopOverview />)

    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])
    expect(returnState()).toBe('active')
    expect(examplesShown()).toEqual(['true', 'true', 'true', 'true'])
    expect(screen.getByText('Member gets a link to the replay')).toBeVisible()
    expect(screen.getByRole('button', { name: 'Play diagram animation' })).toBeVisible()
    expect(vi.getTimerCount()).toBe(0)
    // Paused, highlights settle at once instead of fading in.
    expect(document.querySelector('.loop-overview')).not.toHaveAttribute('data-playing')

    advance(20000)
    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])
  })

  it('switches between the finished examples with the picker while paused', () => {
    render(<AnswerLoopOverview />)

    fireEvent.click(screen.getByRole('button', { name: 'Docs don’t cover it' }))
    expect(pressedRun()).toEqual(['Docs don’t cover it'])
    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])
    expect(examplesShown()).toEqual(['true', 'true', 'true', 'true'])
    expect(screen.getByText('Your team can pick up the question')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Answered from docs' }))
    expect(pressedRun()).toEqual(['Answered from docs'])
    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])
    expect(screen.getByText('Member gets a link to the replay')).toBeVisible()
    advance(20000)
    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])
  })

  it('highlights each step in order, then the loop back into the docs, then restarts', () => {
    render(<AnswerLoopOverview />)
    play()
    expect(document.querySelector('.loop-overview')).toHaveAttribute('data-playing', 'true')

    expect(stepStates()).toEqual(['active', 'idle', 'idle', 'idle'])
    expect(returnState()).toBe('idle')

    advance(2000)
    expect(stepStates()).toEqual(['done', 'active', 'idle', 'idle'])
    advance(2000)
    expect(stepStates()).toEqual(['done', 'done', 'active', 'idle'])
    advance(2000)
    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])

    advance(2000)
    expect(returnState()).toBe('active')
    // Saved knowledge feeds the next draft, so the docs step lights up again.
    expect(stepStates()).toEqual(['done', 'active', 'done', 'done'])

    advance(2600)
    expect(stepStates()).toEqual(['active', 'idle', 'idle', 'idle'])
    expect(returnState()).toBe('idle')
  })

  it('reveals the worked example one step at a time', () => {
    render(<AnswerLoopOverview />)
    play()

    expect(examplesShown()).toEqual(['true', 'false', 'false', 'false'])
    expect(
      screen.getByText('Where can I watch the workshop replay?'),
    ).toBeVisible()
    const hidden = document.querySelectorAll('.loop-example')[1]
    expect(hidden).toHaveAttribute('aria-hidden', 'true')

    advance(2000)
    expect(examplesShown()).toEqual(['true', 'true', 'false', 'false'])
    expect(hidden).not.toHaveAttribute('aria-hidden')
    expect(screen.getByRole('list', { name: 'Sources used' })).toHaveTextContent(
      '[1] Workshop replay guide[2] Member resource library',
    )

    steps(2)
    expect(examplesShown()).toEqual(['true', 'true', 'true', 'true'])
    expect(screen.getByText('Member gets a link to the replay')).toBeVisible()
  })

  it('alternates to the held-back example after each full pass', () => {
    render(<AnswerLoopOverview />)
    play()
    expect(pressedRun()).toEqual(['Answered from docs'])

    finishRun()
    expect(pressedRun()).toEqual(['Docs don’t cover it'])
    expect(stepStates()).toEqual(['active', 'idle', 'idle', 'idle'])
    expect(
      screen.getByText('Can I bring a guest to the next meetup?'),
    ).toBeVisible()

    steps(3)
    const final = document.querySelectorAll<HTMLElement>('.loop-example')[3]
    expect(final.dataset.tone).toBe('warn')
    expect(final).toHaveTextContent('Your team can pick up the question')

    finishRun()
    expect(pressedRun()).toEqual(['Answered from docs'])
  })

  it('switches examples and restarts from the first step when a run is picked', () => {
    render(<AnswerLoopOverview />)
    play()
    steps(2)
    expect(stepStates()).toEqual(['done', 'done', 'active', 'idle'])

    fireEvent.click(screen.getByRole('button', { name: 'Docs don’t cover it' }))
    expect(pressedRun()).toEqual(['Docs don’t cover it'])
    expect(stepStates()).toEqual(['active', 'idle', 'idle', 'idle'])
    expect(examplesShown()).toEqual(['true', 'false', 'false', 'false'])
    expect(
      screen.queryByText('Where can I watch the workshop replay?'),
    ).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Answered from docs' }))
    expect(pressedRun()).toEqual(['Answered from docs'])
    expect(
      screen.getByText('Where can I watch the workshop replay?'),
    ).toBeVisible()
  })

  it('stops advancing while paused and resumes on play', () => {
    render(<AnswerLoopOverview />)
    play()
    fireEvent.click(screen.getByRole('button', { name: 'Pause diagram animation' }))
    advance(10000)
    expect(stepStates()).toEqual(['active', 'idle', 'idle', 'idle'])

    fireEvent.click(screen.getByRole('button', { name: 'Play diagram animation' }))
    advance(2000)
    expect(stepStates()).toEqual(['done', 'active', 'idle', 'idle'])
  })

  it('shows the whole example while paused, including after picking a run', () => {
    render(<AnswerLoopOverview />)
    play()
    expect(examplesShown()).toEqual(['true', 'false', 'false', 'false'])

    fireEvent.click(screen.getByRole('button', { name: 'Pause diagram animation' }))
    expect(examplesShown()).toEqual(['true', 'true', 'true', 'true'])
    expect(screen.getByText('Member gets a link to the replay')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Docs don’t cover it' }))
    expect(pressedRun()).toEqual(['Docs don’t cover it'])
    expect(examplesShown()).toEqual(['true', 'true', 'true', 'true'])
    expect(
      document.querySelectorAll('.loop-example[aria-hidden="true"]'),
    ).toHaveLength(0)
    expect(screen.getByText('No guide covers the guest policy')).toBeVisible()
    expect(screen.getByText('Your team can pick up the question')).toBeVisible()
    advance(10000)
    // A pick while paused shows that example finished, on the reply card.
    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])

    // Playing again goes back to revealing one step at a time.
    fireEvent.click(screen.getByRole('button', { name: 'Play diagram animation' }))
    expect(examplesShown()).toEqual(['true', 'false', 'false', 'false'])
    advance(2000)
    expect(examplesShown()).toEqual(['true', 'true', 'false', 'false'])
  })

  it('does not advance while the tab is hidden', () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    render(<AnswerLoopOverview />)
    play()
    advance(10000)
    expect(stepStates()).toEqual(['active', 'idle', 'idle', 'idle'])
  })

  it('renders as a static diagram without highlights or controls under reduced motion', () => {
    render(<AnswerLoopOverview />)
    setReducedMotion(true)

    expect(stepStates()).toEqual(['static', 'static', 'static', 'static'])
    expect(returnState()).toBe('static')
    expect(examplesShown()).toEqual(['true', 'true', 'true', 'true'])
    expect(
      screen.queryByRole('button', { name: /diagram animation/ }),
    ).not.toBeInTheDocument()
    advance(20000)
    expect(stepStates()).toEqual(['static', 'static', 'static', 'static'])
    expect(pressedRun()).toEqual(['Answered from docs'])

    // The picker still works without motion, showing the whole example at once.
    fireEvent.click(screen.getByRole('button', { name: 'Docs don’t cover it' }))
    expect(examplesShown()).toEqual(['true', 'true', 'true', 'true'])
    expect(screen.getByText('Your team can pick up the question')).toBeVisible()
  })
  it('pauses when the tab is hidden and resumes when it becomes visible again', () => {
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    render(<AnswerLoopOverview />)
    play()
    advance(2000)
    expect(stepStates()).toEqual(['done', 'active', 'idle', 'idle'])

    hidden.mockReturnValue(true)
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    advance(10000)
    expect(stepStates()).toEqual(['done', 'active', 'idle', 'idle'])

    hidden.mockReturnValue(false)
    act(() => document.dispatchEvent(new Event('visibilitychange')))
    advance(2000)
    expect(stepStates()).toEqual(['done', 'done', 'active', 'idle'])
  })

  it('returns to the paused last step with a play control when reduced motion is turned off', () => {
    render(<AnswerLoopOverview />)
    setReducedMotion(true)
    expect(stepStates()).toEqual(['static', 'static', 'static', 'static'])

    setReducedMotion(false)
    expect(stepStates()).toEqual(['done', 'done', 'done', 'active'])
    expect(returnState()).toBe('active')
    play()
    expect(returnState()).toBe('idle')
    expect(stepStates()).toEqual(['active', 'idle', 'idle', 'idle'])
    advance(2000)
    expect(stepStates()).toEqual(['done', 'active', 'idle', 'idle'])
  })

  it('leaves no pending timer or listeners behind after unmount', () => {
    const addMotion = vi.spyOn(preference, 'addEventListener')
    const removeMotion = vi.spyOn(preference, 'removeEventListener')
    const addDocument = vi.spyOn(document, 'addEventListener')
    const removeDocument = vi.spyOn(document, 'removeEventListener')
    const { unmount } = render(<AnswerLoopOverview />)
    play()
    expect(vi.getTimerCount()).toBeGreaterThan(0)

    unmount()

    expect(vi.getTimerCount()).toBe(0)
    const motionListener = addMotion.mock.calls.find(([type]) => type === 'change')?.[1]
    expect(motionListener).toBeDefined()
    expect(removeMotion).toHaveBeenCalledWith('change', motionListener)
    const visibilityListener = addDocument.mock.calls.find(
      ([type]) => type === 'visibilitychange',
    )?.[1]
    expect(visibilityListener).toBeDefined()
    expect(removeDocument).toHaveBeenCalledWith('visibilitychange', visibilityListener)
  })

  // On a docs page the page's own heading names the section and the
  // page lists the channels elsewhere, so both can be switched off.
  it('drops its heading but stays named for screen readers when the title is off', () => {
    render(<AnswerLoopOverview showTitle={false} />)
    expect(screen.queryByRole('heading', { level: 2 })).toBeNull()
    expect(
      screen.getByRole('figure', { name: 'Every interaction makes your community stronger' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Example' })).toBeInTheDocument()
  })

  it('leaves out the channel row when channels are off, and keeps the steps', () => {
    render(<AnswerLoopOverview showChannels={false} />)
    expect(screen.queryByRole('group', { name: 'Supported channels' })).toBeNull()
    expect(document.getElementById('integrations')).toBeNull()
    expect(screen.getAllByRole('listitem').length).toBeGreaterThanOrEqual(4)
  })
})
