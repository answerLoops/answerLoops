// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest'
import { eventForClick, track, TRACK_EVENT, type TrackedAction } from '@/lib/analytics/events'
import { diagnosticCommunityProperties } from '@/lib/marketing/diagnostic/analytics'

function element(html: string): Element {
  document.body.innerHTML = html
  return document.body.querySelector('[data-hit]')!
}

describe('named analytics events', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    document.cookie = 'al_analytics_consent=; Max-Age=0; Path=/'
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

  it('counts an estimate without cookies and only includes its submitted figures after consent', () => {
    const seen: TrackedAction[] = []
    const listen = (e: Event) => seen.push((e as CustomEvent<TrackedAction>).detail)
    const data = {
      properties: { private_community: true },
      consentedProperties: { monthly_questions: 100, manual_minutes: 8 },
    }
    window.addEventListener(TRACK_EVENT, listen)
    try {
      document.cookie = 'al_analytics_consent=denied; Path=/'
      track('diagnostic_estimate_calculated', data)
      document.cookie = 'al_analytics_consent=granted; Path=/'
      track('diagnostic_estimate_calculated', data)
    } finally {
      window.removeEventListener(TRACK_EVENT, listen)
    }
    expect(seen).toEqual([
      { name: 'diagnostic_estimate_calculated', properties: data.properties },
      { name: 'diagnostic_estimate_calculated', ...data },
    ])
  })

  it('only derives a hostname and recognized GitHub repository from the submitted address', () => {
    expect(diagnosticCommunityProperties('github.com/Project/Framework/discussions?ref=example#anchor'))
      .toEqual({ community_host: 'github.com', github_repository: 'project/framework' })
    expect(diagnosticCommunityProperties('https://forum.example.org/community/join/invite?ref=example'))
      .toEqual({ community_host: 'forum.example.org' })
    expect(diagnosticCommunityProperties('https://localhost/')).toEqual({})
    expect(diagnosticCommunityProperties('https://<user>@forum.example.org/')).toEqual({})
  })
})
