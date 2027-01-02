// @vitest-environment happy-dom
import { describe, it, expect, afterEach } from 'vitest'
import { eventForClick, track, TRACK_EVENT, type TrackedAction } from '@/lib/analytics/events'
import { diagnosticCommunityProperties } from '@/lib/marketing/diagnostic/analytics'
import type { ResponseReport } from '@/lib/marketing/diagnostic/types'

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

  it('counts a report without consent and only includes submitted community details after consent', () => {
    const seen: TrackedAction[] = []
    const listen = (e: Event) => seen.push((e as CustomEvent<TrackedAction>).detail)
    const data = {
      properties: { platform: 'github', period: '90d' },
      consentedProperties: { community_host: 'github.com', github_repository: 'project/framework' },
    }
    window.addEventListener(TRACK_EVENT, listen)
    try {
      track('diagnostic_report_completed', data)
      document.cookie = 'al_analytics_consent=granted; Path=/'
      track('diagnostic_report_completed', data)
    } finally {
      window.removeEventListener(TRACK_EVENT, listen)
    }
    expect(seen).toEqual([
      { name: 'diagnostic_report_completed', properties: data.properties },
      { name: 'diagnostic_report_completed', ...data },
    ])
  })

  it('only derives a hostname and recognized public GitHub repository from report evidence', () => {
    const report = {
      sourceUrl: 'https://github.com/Project/Framework/discussions?ref=example#anchor', threadsRead: 14, sampledSource: 'github',
    } as ResponseReport
    expect(diagnosticCommunityProperties(report)).toEqual({ community_host: 'github.com', github_repository: 'project/framework' })
    expect(diagnosticCommunityProperties({ ...report, sourceUrl: 'https://forum.example.org/community/join/invite?ref=example' }))
      .toEqual({ community_host: 'forum.example.org' })
    expect(diagnosticCommunityProperties({ ...report, threadsRead: 0 })).toEqual({})
  })
})
