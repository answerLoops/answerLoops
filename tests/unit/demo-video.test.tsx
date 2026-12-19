// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { DemoVideo } from '@/components/marketing/demo-video'
import { DEMO_VIDEOS, MARKETING_MEDIA_ORIGIN } from '@/lib/marketing/media'

/**
 * The demo loop autoplays muted for most visitors, but someone who has asked
 * the system for reduced motion must not get a moving picture they did not
 * start. The component reads that preference after mount and keeps following
 * it if it changes while the page is open.
 */

type Listener = () => void

function stubReducedMotion(initial: boolean) {
  const listeners = new Set<Listener>()
  const query = {
    matches: initial,
    media: '(prefers-reduced-motion: reduce)',
    addEventListener: (_: string, fn: Listener) => listeners.add(fn),
    removeEventListener: (_: string, fn: Listener) => listeners.delete(fn),
  }
  vi.stubGlobal('matchMedia', vi.fn(() => query))
  return {
    set(matches: boolean) {
      query.matches = matches
      act(() => listeners.forEach((fn) => fn()))
    },
    listenerCount: () => listeners.size,
  }
}

let play: ReturnType<typeof vi.fn>
let pause: ReturnType<typeof vi.fn>

beforeEach(() => {
  play = vi.fn(() => Promise.resolve())
  pause = vi.fn()
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(play as never)
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(pause as never)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function video() {
  return screen.getByLabelText(DEMO_VIDEOS['discord-draft'].description) as HTMLVideoElement
}

describe('DemoVideo', () => {
  it('serves the loop and poster from the media host, with no link beside it', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="discord-draft" />)
    const v = video()
    expect(v.getAttribute('src')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/discord-draft-loop.mp4`)
    expect(v.getAttribute('poster')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/discord-draft-loop-poster.png`)
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('is muted, loops and plays inline so phones allow it to autoplay', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="discord-draft" />)
    const v = video()
    expect(v.muted).toBe(true)
    expect(v.loop).toBe(true)
    expect(v.hasAttribute('playsinline')).toBe(true)
  })

  it('plays without controls when motion is allowed', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="discord-draft" />)
    expect(play).toHaveBeenCalled()
    expect(pause).not.toHaveBeenCalled()
    expect(video().controls).toBe(false)
  })

  it('stays paused with controls when the visitor asks for reduced motion', () => {
    stubReducedMotion(true)
    render(<DemoVideo demo="discord-draft" />)
    expect(play).not.toHaveBeenCalled()
    expect(pause).toHaveBeenCalled()
    expect(video().controls).toBe(true)
  })

  it('follows the preference when it changes while the page is open', () => {
    const motion = stubReducedMotion(false)
    render(<DemoVideo demo="discord-draft" />)
    expect(video().controls).toBe(false)

    motion.set(true)
    expect(pause).toHaveBeenCalled()
    expect(video().controls).toBe(true)

    play.mockClear()
    motion.set(false)
    expect(play).toHaveBeenCalled()
    expect(video().controls).toBe(false)
  })

  it('does not throw when the browser refuses autoplay', async () => {
    stubReducedMotion(false)
    play.mockImplementation(() => Promise.reject(new DOMException('blocked', 'NotAllowedError')))
    render(<DemoVideo demo="discord-draft" />)
    await act(async () => {})
    expect(video()).toBeTruthy()
  })

  it('stops listening for the preference after unmount', () => {
    const motion = stubReducedMotion(false)
    const { unmount } = render(<DemoVideo demo="discord-draft" />)
    expect(motion.listenerCount()).toBe(1)
    unmount()
    expect(motion.listenerCount()).toBe(0)
  })
})

// The 3 AM film tells a story with a beginning and an end, so it is a film,
// not a loop: it must never start moving on its own, and the reader always
// has the controls to play, pause and scrub it.
describe('DemoVideo film', () => {
  function film() {
    return screen.getByLabelText(DEMO_VIDEOS['three-am'].description) as HTMLVideoElement
  }

  it('serves the film and its poster from the media host', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="three-am" />)
    expect(film().getAttribute('src')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/three-am.mp4`)
    expect(film().getAttribute('poster')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/three-am-poster.png`)
  })

  it('waits for the reader to press play, with controls shown and no loop', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="three-am" />)
    const v = film()
    expect(play).not.toHaveBeenCalled()
    expect(v.autoplay).toBe(false)
    expect(v.controls).toBe(true)
    expect(v.loop).toBe(false)
    expect(v.muted).toBe(true)
    expect(v.hasAttribute('playsinline')).toBe(true)
  })

  it('plays the docs cut of the film as a film, from its own file', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="three-am-docs" />)
    const v = screen.getByLabelText(DEMO_VIDEOS['three-am-docs'].description) as HTMLVideoElement
    expect(v.getAttribute('src')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/three-am-docs.mp4`)
    expect(v.getAttribute('poster')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/three-am-docs-poster.png`)
    expect(v.controls).toBe(true)
    expect(v.autoplay).toBe(false)
    expect(play).not.toHaveBeenCalled()
  })

  it('plays the cloud quickstart as a film, from its own file', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="cloud-quickstart" />)
    const v = screen.getByLabelText(DEMO_VIDEOS['cloud-quickstart'].description) as HTMLVideoElement
    expect(v.getAttribute('src')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/cloud-quickstart.mp4`)
    expect(v.getAttribute('poster')).toBe(`${MARKETING_MEDIA_ORIGIN}/video/cloud-quickstart-poster.png`)
    expect(v.controls).toBe(true)
    expect(v.autoplay).toBe(false)
    expect(play).not.toHaveBeenCalled()
  })
})

// On the landing page hero the film starts by itself, muted and on repeat,
// so a visitor sees the product working without pressing play. Reduced
// motion still wins: those visitors get the poster and the controls.
describe('DemoVideo film with autoplay', () => {
  function film() {
    return screen.getByLabelText(DEMO_VIDEOS['three-am'].description) as HTMLVideoElement
  }

  it('starts playing muted and repeats, with controls shown', () => {
    stubReducedMotion(false)
    render(<DemoVideo demo="three-am" autoplay />)
    const v = film()
    expect(play).toHaveBeenCalledTimes(1)
    expect(v.loop).toBe(true)
    expect(v.muted).toBe(true)
    expect(v.controls).toBe(true)
    expect(v.hasAttribute('playsinline')).toBe(true)
  })

  it('does not start for a visitor who asked for reduced motion', () => {
    stubReducedMotion(true)
    render(<DemoVideo demo="three-am" autoplay />)
    expect(play).not.toHaveBeenCalled()
    expect(film().controls).toBe(true)
  })

  it('pauses when reduced motion is turned on while it plays, and resumes when it is off', () => {
    const motion = stubReducedMotion(false)
    render(<DemoVideo demo="three-am" autoplay />)
    expect(play).toHaveBeenCalledTimes(1)
    motion.set(true)
    expect(pause).toHaveBeenCalledTimes(1)
    motion.set(false)
    expect(play).toHaveBeenCalledTimes(2)
  })

  it('stops listening for the preference once it is removed', () => {
    const motion = stubReducedMotion(false)
    const { unmount } = render(<DemoVideo demo="three-am" autoplay />)
    expect(motion.listenerCount()).toBe(1)
    unmount()
    expect(motion.listenerCount()).toBe(0)
  })

  it('does not listen for the preference when autoplay is off', () => {
    const motion = stubReducedMotion(false)
    render(<DemoVideo demo="three-am" />)
    expect(motion.listenerCount()).toBe(0)
  })
})
