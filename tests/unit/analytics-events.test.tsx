// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest'
import { eventForClick, track, TRACK_EVENT } from '@/lib/analytics/events'

function element(html: string): Element {
  document.body.innerHTML = html
  return document.body.querySelector('[data-hit]')!
}

describe('named analytics events', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  it.each([
    ['<a href="https://app.answerloops.com/start-trial"><span data-hit>Start</span></a>', 'start_trial_clicked'],
    ['<a data-hit href="https://app.answerloops.com/login?plan=standard">Start</a>', 'start_trial_clicked'],
    ['<a data-hit href="https://app.answerloops.com/login">Log in</a>', 'login_clicked'],
    ['<a data-hit href="https://github.com/answerLoops/answerLoops">GitHub</a>', 'github_clicked'],
    ['<a data-hit href="https://app.answerloops.com/login?mode=signin">Log in</a>', 'login_clicked'],
    ['<a data-hit href="https://cal.com/answerloops/15min">Talk to us</a>', 'talk_to_us_clicked'],
    ['<a data-hit href="https://github.com/answerLoops/answerLoops/discussions">Community</a>', 'github_clicked'],
    ['<video data-hit></video>', 'demo_video_clicked'],
    ['<a data-hit href="https://answerloops.com/pricing">Pricing</a>', null],
    ['<button data-hit>Toggle</button>', null],
  ])('names the click on %s', (html, name) => {
    expect(eventForClick(element(html))).toBe(name)
  })

  it('announces a named action to whoever is listening', () => {
    const seen: string[] = []
    const listen = (e: Event) => seen.push((e as CustomEvent<string>).detail)
    window.addEventListener(TRACK_EVENT, listen)
    track('newsletter_signup')
    window.removeEventListener(TRACK_EVENT, listen)
    expect(seen).toEqual(['newsletter_signup'])
  })
})
