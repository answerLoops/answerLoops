// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommunityDiagnostic } from '@/components/marketing/community-diagnostic'
import { TRACK_EVENT, type TrackedAction } from '@/lib/analytics/events'
import type { DiagnosticResult, ResponseReport } from '@/lib/marketing/diagnostic/types'

const communityUrl = 'https://forum.example.org/'
const report: ResponseReport = {
  period: '60d', sourceUrl: communityUrl, startAt: '2026-05-02T00:00:00Z', endAt: '2026-07-01T00:00:00Z',
  threadsRead: 15, windowsRead: 3, windowsRequested: 3, eligible: 11, classificationUnknown: 2,
  within24h: 7, after24h: 2, noPublicReply: 1, unknown: 1, grade: 'C', medianFirstReplyMinutes: 504, examples: [],
}
const result: DiagnosticResult = {
  intent: 'report', responseReport: report, question: null, questionUrl: null, answer: null, source: null,
  review: 'no-question', sampled: 15, sampleLabel: 'public threads',
}
function setup(overrides: Partial<ResponseReport> = {}, confirmationSent = true) {
  const fetch = vi.fn(async (url: string, _init: RequestInit) => new Response(JSON.stringify(
    url.endsWith('-lead') ? { ok: true, confirmationSent } : { ...result, responseReport: { ...report, ...overrides } }
  ), { headers: { 'Content-Type': 'application/json' } }))
  vi.stubGlobal('fetch', fetch)
  render(<CommunityDiagnostic startHref="/login" forumConnectHref="https://app.answerloops.com/integrations?tab=discourse" leadEnabled />)
  return fetch
}
function submit(platform = 'discourse', url = communityUrl) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Community platform' }), { target: { value: platform } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Analysis period' }), { target: { value: '60d' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Public community URL' }), { target: { value: url } })
  fireEvent.submit(document.querySelector('#diagnostic-form')!)
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
describe('community support report', () => {
  it('ties a submission, completed report, and evidence open to one analytics run with cookies declined', async () => {
    const actions: TrackedAction[] = []
    const listen = (event: Event) => actions.push((event as CustomEvent<TrackedAction>).detail)
    window.addEventListener(TRACK_EVENT, listen)
    try {
      document.cookie = 'al_analytics_consent=denied; Path=/'
      setup({ sampledSource: 'discourse' })
      submit('discourse', 'https://forum.example.org/?ref=example#latest')
      await screen.findByRole('button', { name: 'Analyze another community' })
      fireEvent.click(screen.getByRole('button', { name: 'View evidence & grading criteria' }))
      const runId = expect.any(String)
      expect(actions).toEqual([
        { name: 'diagnostic_report_started', properties: {
          diagnostic_run_id: runId, platform: 'discourse', period: '60d', community_host: 'forum.example.org',
        } },
        { name: 'diagnostic_report_completed', properties: {
          diagnostic_run_id: runId, platform: 'discourse', period: '60d', community_host: 'forum.example.org',
          measured_questions: 10, incomplete: false, graded: true,
        } },
        { name: 'diagnostic_evidence_opened', properties: { diagnostic_run_id: runId } },
      ])
      const ids = actions.map(action => typeof action === 'string' ? undefined : action.properties?.diagnostic_run_id)
      expect(new Set(ids).size).toBe(1)
    } finally {
      window.removeEventListener(TRACK_EVENT, listen)
      document.cookie = 'al_analytics_consent=; Max-Age=0; Path=/'
    }
  })

  it('counts a failed report for the searched community without recording the error text', async () => {
    const actions: TrackedAction[] = []
    const listen = (event: Event) => actions.push((event as CustomEvent<TrackedAction>).detail)
    window.addEventListener(TRACK_EVENT, listen)
    try {
      const fetch = setup()
      fetch.mockResolvedValueOnce(Response.json({ error: 'The preview is temporarily unavailable.' }, { status: 503 }))
      submit('github', 'https://github.com/Example/Project')
      await screen.findByText('The preview is temporarily unavailable.', { selector: '[role="alert"]' })
      expect(actions).toHaveLength(2)
      expect(actions[1]).toEqual({
        name: 'diagnostic_report_failed', properties: {
          diagnostic_run_id: expect.any(String), platform: 'github', period: '60d', community_host: 'github.com', github_repository: 'example/project',
        },
      })
    } finally {
      window.removeEventListener(TRACK_EVENT, listen)
    }
  })

  it('defaults to 90 days, shows deterministic metrics, and never renders a draft', async () => {
    const fetch = setup()
    const period = screen.getByRole('combobox', { name: 'Analysis period' })
    expect(period).toHaveValue('90d')
    expect(period).toHaveTextContent('30 days60 days90 days')
    submit()
    const card = await screen.findByRole('article', { name: /support report card$/i })
    expect(card).toHaveTextContent('70%')
    expect(card).toHaveTextContent('8.4 hrs')
    expect(card).toHaveTextContent('Questions measured10')
    expect(card).toHaveTextContent('Reply timing was unavailable for 1 question.')
    expect(card).toHaveTextContent('Support intent could not be determined for 2 sampled posts.')
    expect(screen.queryByRole('article', { name: 'Ticket preview' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Start your free 14-day trial' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show my estimated time spent' }))
    expect(screen.queryByRole('link', { name: 'Start your free 14-day trial' })).toBeNull()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Support questions per month' }), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Calculate time savings' }))
    expect(screen.getByText('30 hrs/mo')).toBeVisible()
    expect(screen.getByRole('link', { name: 'Start your free 14-day trial' })).toHaveAttribute('href', '/login')
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ intent: 'report', platform: 'discourse', communityUrl, period: '60d' })
  })
  it('names the selected GitHub community and updates the headline on the next report', async () => {
    const fetch = setup({ sourceUrl: 'https://github.com/CopilotKit/CopilotKit' })
    submit('github', 'https://github.com/copilotkit/copilotkit')
    const copilot = await screen.findByRole('article', { name: 'CopilotKit support report card' })
    expect(within(copilot).getByRole('heading', { name: 'CopilotKit support report card' })).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Analyze another community' }))
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({
      ...result, responseReport: { ...report, sourceUrl: 'https://github.com/appwrite/appwrite' },
    }), { headers: { 'Content-Type': 'application/json' } }))
    submit('github', 'https://github.com/appwrite/appwrite')
    expect(await screen.findByRole('heading', { name: 'appwrite support report card' })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'CopilotKit support report card' })).toBeNull()
  })
  it('shows the support location, sample size, and public example on an ungraded report', async () => {
    const sourceUrl = 'https://github.com/CopilotKit/CopilotKit'
    const title = 'How should long threads be replayed?'
    const url = `${sourceUrl}/discussions/8241`
    setup({
      sourceUrl, sampledSource: 'github', threadsRead: 51, eligible: 1,
      supportLocation: { channel: 'Discord', evidence: 'official', sourceUrl },
      grade: null, within24h: 0, after24h: 1, noPublicReply: 0, unknown: 0, medianFirstReplyMinutes: 3714,
      examples: [{ title, url, postedAt: '2026-05-09T00:00:00Z', firstReplyAt: '2026-05-11T13:54:00Z', status: 'after-24h' }],
    })
    submit('github', sourceUrl)

    const card = await screen.findByRole('article', { name: 'CopilotKit support report card' })
    expect(within(card).getByRole('heading', { name: 'Private support history · Discord' })).toBeVisible()
    expect(card).toHaveTextContent('We sampled 1 public support question from GitHub after reviewing 51 threads.')
    expect(card).toHaveTextContent('We verified reply history for 1 question.')
    const example = within(within(card).getByRole('region', { name: 'Slowest measured first reply' }))
    expect(example.getByRole('link', { name: title })).toHaveAttribute('href', url)
    expect(example.getByText('First public reply after 2.6 days.')).toBeVisible()
    expect(within(card).getByText('2.6 days', { exact: true })).toBeVisible()
    expect(card).toHaveTextContent('There isn’t enough reliable evidence to assign a grade.')
    expect(card).not.toHaveTextContent('0%')
  })
  it('offers a keyboard-accessible way to scroll a long report and hides the cue at the end', async () => {
    const user = userEvent.setup()
    setup()
    submit()
    const region = await screen.findByRole('region', { name: /support report card$/i })
    // happy-dom does not lay out the card. Set its dimensions on the actual
    // scroll region and notify the component via a scroll event.
    Object.defineProperties(region, {
      clientHeight: { configurable: true, value: 360 },
      scrollHeight: { configurable: true, value: 900 },
    })
    fireEvent.scroll(region)

    expect(region).toHaveAttribute('tabindex', '0')
    // The report can be on screen before the scroll listener is attached.
    const cue = await screen.findByRole('button', { name: 'Scroll for more' })
    expect(cue).toHaveAttribute('aria-controls', region.id)
    const scrollBy = vi.fn<(options: ScrollToOptions) => void>()
    Object.defineProperty(region, 'scrollBy', { configurable: true, value: scrollBy })
    await user.click(cue)
    expect(region).toHaveFocus()
    expect(scrollBy).toHaveBeenCalledOnce()
    expect(scrollBy.mock.calls[0][0].top).toBeGreaterThan(0)

    region.scrollTop = 540
    fireEvent.scroll(region)
    expect(screen.queryByRole('button', { name: 'Scroll for more' })).not.toBeInTheDocument()
    expect(region).toHaveFocus()

    region.scrollTop = 240
    fireEvent.scroll(region)
    expect(screen.getByRole('button', { name: 'Scroll for more' })).toBeVisible()
  })
  it('updates the cue when a resize changes whether the complete report fits', async () => {
    setup()
    submit()
    const region = await screen.findByRole('region', { name: /support report card$/i })
    let viewportHeight = 360
    Object.defineProperties(region, {
      clientHeight: { configurable: true, get: () => viewportHeight },
      scrollHeight: { configurable: true, value: 360 },
    })
    fireEvent(window, new Event('resize'))

    expect(screen.queryByRole('button', { name: 'Scroll for more' })).not.toBeInTheDocument()
    expect(within(region).getByRole('heading', { name: /support report card$/i })).toBeVisible()

    // The report can be on screen before the resize listener is attached.
    viewportHeight = 300
    fireEvent(window, new Event('resize'))
    expect(await screen.findByRole('button', { name: 'Scroll for more' })).toBeVisible()
  })
  it('keeps feedback and lead capture available for an ungraded platform', async () => {
    setup({ grade: null, within24h: 0, after24h: 0, noPublicReply: 0, eligible: 0, unknown: 0, medianFirstReplyMinutes: null, windowsRead: 0, classificationUnknown: 0 })
    submit('other')
    const card = await screen.findByRole('article', { name: /support report card$/i })
    expect(card).toHaveTextContent('There isn’t enough reliable evidence to assign a grade.')
    expect(card).toHaveTextContent('We couldn’t read the public community history for this report.')
    expect(within(card).queryByRole('heading', { name: /private support history/i })).toBeNull()
    expect(within(card).queryByRole('link', { name: 'Start your free trial' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Request platform support by email' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Email my report card' })).toBeVisible()
  })
  it('keeps a verified Slack location separate from public issue timing and the support grade', async () => {
    const sourceUrl = 'https://github.com/example/project'
    const supportPage = 'https://project.example.org/support'
    const fetch = setup({
      sourceUrl, sampledSource: 'github', grade: null, threadsRead: 48, eligible: 0, classificationUnknown: 0,
      within24h: 0, after24h: 0, noPublicReply: 0, unknown: 0, medianFirstReplyMinutes: null,
      supportLocation: { channel: 'Slack', evidence: 'official', sourceUrl: supportPage },
      publicIssueSample: {
        sourceUrl: sourceUrl + '/issues', issuesRead: 48, historiesChecked: 12, issuesWithReply: 9,
        noPublicReply: 3, medianFirstReplyMinutes: 2880,
      },
    })
    submit('github', sourceUrl)
    const card = within(await screen.findByRole('article', { name: /support report card$/i }))
    const privateHistory = card.getByRole('region', { name: 'Private support history · Slack' })
    expect(privateHistory).toHaveTextContent('The project lists Slack as a support channel. Viewing those conversations requires access.')
    expect(within(privateHistory).getByRole('link', { name: 'View the project’s support information' })).toHaveAttribute('href', supportPage)
    const issueSample = card.getByRole('region', { name: 'Public GitHub issue sample' })
    expect(issueSample).toHaveTextContent('48 public issues read · 12 reply histories verified · 9 with a first public reply.')
    expect(issueSample).toHaveTextContent('Median first public reply: 2.0 days.')
    expect(card.queryByLabelText(/response grade/i)).toBeNull()
    expect(card.queryByText('Received a first public reply within 24 hours')).toBeNull()
    expect(card.getByText('answerLoops supports private Slack communities.')).toBeVisible()
    const trial = screen.getByRole('link', { name: 'Start your free trial' })
    expect(trial).toHaveAttribute('href', '/login')
    expect(trial).toHaveAccessibleDescription('If you manage a Slack workspace, you can connect it to answerLoops.')
    expect(screen.getByRole('button', { name: 'Show my estimated time spent' })).toBeVisible()
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({ platform: 'github', communityUrl: sourceUrl })
    fireEvent.click(screen.getByRole('button', { name: 'Analyze another community' }))
    expect(screen.queryByRole('link', { name: 'Start your free trial' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Get my response report' })).toBeVisible()
  })
  it('shows the blocked public forum alongside independently verified GitHub evidence', async () => {
    const repository = 'https://github.com/example/project'
    const fetch = setup({
      sourceUrl: repository, sampledSource: 'github',
      forumAccess: { url: communityUrl, state: 'blocked' },
      publicIssueSample: {
        sourceUrl: `${repository}/issues`, issuesRead: 18, historiesChecked: 12, issuesWithReply: 9,
        noPublicReply: 3, medianFirstReplyMinutes: 120,
      },
    })
    submit('github', repository)

    const card = within(await screen.findByRole('article', { name: 'project support report card' }))
    const forum = card.getByRole('region', { name: 'Public forum access is blocked' })
    expect(within(forum).getByRole('link', { name: 'Visit the support forum' })).toHaveAttribute('href', communityUrl)
    expect(card.getByText('Public GitHub support grade')).toBeVisible()
    expect(card.getByLabelText('Response grade C')).toBeVisible()
    expect(card.getByRole('region', { name: 'Public GitHub issue sample' })).toHaveTextContent(
      '18 public issues read · 12 reply histories verified · 9 with a first public reply.',
    )
    const connect = screen.getByRole('link', { name: 'Connect my forum' })
    expect(connect).toHaveAttribute('href', 'https://app.answerloops.com/integrations?tab=discourse')
    expect(connect).toHaveAccessibleDescription(/If you administer this forum/)
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toMatchObject({ platform: 'github', communityUrl: repository })
  })
  it('keeps an unreadable direct forum ungraded and clears its notice on a fresh report', async () => {
    const user = userEvent.setup()
    const fetch = setup({
      sampledSource: 'discourse', forumAccess: { url: communityUrl, state: 'blocked' },
      grade: null, threadsRead: 0, windowsRead: 0, eligible: 0, classificationUnknown: 0,
      within24h: 0, after24h: 0, noPublicReply: 0, unknown: 0, medianFirstReplyMinutes: null,
    })
    submit('discourse')

    const card = within(await screen.findByRole('article', { name: /support report card$/i }))
    expect(card.getByRole('heading', { name: 'Public forum access is blocked' })).toBeVisible()
    expect(card.queryByRole('heading', { name: /private support history/i })).toBeNull()
    expect(card.queryByRole('region', { name: 'Public GitHub issue sample' })).toBeNull()
    expect(card.queryByLabelText(/response grade/i)).toBeNull()
    expect(screen.getByRole('link', { name: 'Connect my forum' })).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Analyze another community' }))
    expect(screen.queryByRole('link', { name: 'Connect my forum' })).toBeNull()
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ ...result, responseReport: { ...report, sampledSource: 'discourse' } }), {
      headers: { 'Content-Type': 'application/json' },
    }))
    submit('discourse')
    expect(await screen.findByRole('article', { name: /support report card$/i })).toBeVisible()
    expect(screen.queryByRole('heading', { name: 'Public forum access is blocked' })).toBeNull()
    expect(screen.queryByRole('link', { name: 'Connect my forum' })).toBeNull()
  })
  it('offers a trial for the submitted Discord source without inventing a public sample or official endorsement', async () => {
    const invite = 'https://discord.gg/example'
    setup({
      sourceUrl: invite, threadsRead: 0, windowsRead: 0, eligible: 0, classificationUnknown: 0,
      within24h: 0, after24h: 0, noPublicReply: 0, unknown: 0, grade: null, medianFirstReplyMinutes: null,
      supportLocation: { channel: 'Discord', evidence: 'submitted' },
    })
    submit('other', invite)
    const card = within(await screen.findByRole('article', { name: /support report card$/i }))
    expect(card.getByRole('region', { name: 'Private support history · Discord' })).toHaveTextContent(
      'Viewing conversations from this Discord link requires access.',
    )
    expect(card.queryByRole('link', { name: 'View the project’s support information' })).toBeNull()
    expect(card.queryByRole('region', { name: 'Public GitHub issue sample' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Start your free trial' })).toHaveAttribute('href', '/login')
  })
  it('leaves the report form usable without implying a private channel when the request fails', async () => {
    const fetch = setup()
    fetch.mockRejectedValueOnce(new TypeError('Network error'))
    submit('github', 'https://github.com/example/project')
    expect(await screen.findByRole('alert')).toHaveTextContent('Please try again.')
    expect(screen.getByRole('textbox', { name: 'Public community URL' })).toHaveValue('https://github.com/example/project')
    expect(screen.queryByRole('link', { name: 'Start your free trial' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Get my response report' })).toBeEnabled()
  })
  it('withholds the score when classification cannot identify support questions', async () => {
    setup({ grade: null, eligible: 0, within24h: 0, after24h: 0, noPublicReply: 0, unknown: 0, medianFirstReplyMinutes: null, classificationUnknown: 15 })
    submit()
    const card = await screen.findByRole('article', { name: /support report card$/i })
    expect(card).toHaveTextContent('Some posts could not be reliably identified as support questions.')
    expect(card).toHaveTextContent('Support intent could not be determined for 15 sampled posts.')
    expect(within(card).queryByText('Received a first public reply within 24 hours')).toBeNull()
  })
  it('sends a report-only request with the report metrics', async () => {
    const fetch = setup()
    submit()
    await screen.findByRole('article', { name: /support report card$/i })
    fireEvent.click(screen.getByRole('button', { name: 'Show my estimated time spent' }))
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Support questions per month' }), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Calculate time savings' }))
    fireEvent.click(screen.getByRole('button', { name: 'Email my report card' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Your email address' }), { target: { value: 'review@example.org' } })
    fireEvent.click(screen.getByRole('button', { name: 'Email my report card' }))
    expect(await screen.findByText('Your report card is on its way to your inbox.')).toBeVisible()
    const [url, options] = fetch.mock.calls[1]
    expect(url).toBe('/api/community-diagnostic-lead')
    expect(JSON.parse(String(options.body))).toMatchObject({ email: 'review@example.org', consent:true, followUp:false, platform:'Discourse', communityUrl, estimate:{questions:500,coverage:60,manual:8,review:2}, report:{period:'60d',grade:'C',within24h:7,medianFirstReplyMinutes:504,classificationUnknown:2} })
  })
  it.each([false, true])('respects personal follow-up consent in partial delivery messaging (%s)', async followUp => {
    const fetch = setup({}, false)
    submit()
    await screen.findByRole('article', { name: /support report card$/i })
    fireEvent.click(screen.getByRole('button', { name: 'Email my report card' }))
    fireEvent.change(screen.getByRole('textbox', { name: 'Your email address' }), { target: { value: 'review@example.org' } })
    const reviewOptIn = screen.getByRole('checkbox', { name: 'I’d like the answerLoops team to review my report and follow up by email.' })
    expect(reviewOptIn).not.toBeChecked()
    if (followUp) fireEvent.click(reviewOptIn)
    fireEvent.click(screen.getByRole('button', { name: 'Email my report card' }))
    const message = await screen.findByRole('status')
    expect(message).toHaveTextContent(followUp ? 'We’ll follow up personally.' : 'You can still view your report card here.')
    if (!followUp) expect(message).not.toHaveTextContent('We’ll follow up personally.')
    expect(JSON.parse(String(fetch.mock.calls[1][1].body))).toMatchObject({ followUp })
  })
  it('keeps evidence visible in a separate panel and backs out without changing the report', async () => {
    setup()
    submit()
    await screen.findByRole('article', { name: /support report card$/i })
    fireEvent.click(screen.getByRole('button', { name: 'View evidence & grading criteria' }))
    expect(screen.getByText('We use the answerLoops 24-hour response target, not an industry average.')).toBeVisible()
    expect(screen.getByText('No verified question examples are available for this sample.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Back to report card' }))
    expect(screen.getByRole('article', { name: /support report card$/i })).toBeVisible()
  })
  it('shows an unanswered public example without replacing the metrics on a graded report', async () => {
    const title = 'How do I export my settings?'
    const url = new URL('t/12', communityUrl).href
    setup({
      examples: [{ title, url, postedAt: '2026-06-09T00:00:00Z', firstReplyAt: null, status: 'no-public-reply' }],
    })
    submit()

    const card = within(await screen.findByRole('article', { name: /support report card$/i }))
    const example = within(card.getByRole('region', { name: 'Public question with no observed reply' }))
    expect(example.getByRole('link', { name: title })).toHaveAttribute('href', url)
    expect(example.getByText('No public reply observed.')).toBeVisible()
    expect(card.getByLabelText('Response grade C')).toBeVisible()
    expect(card.getByText('70%')).toBeVisible()
  })
  it('offers a calculator to private communities without running a public assessment', async () => {
    const fetch=setup()
    fireEvent.click(screen.getByRole('button', {name:'Private community? Estimate support time instead'}))
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Support questions per month' }), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Calculate time savings' }))
    expect(screen.getByText('30 hrs/mo')).toBeVisible()
    expect(screen.getByRole('link', {name:/See a sample reviewed answer/})).toHaveAttribute('href','/support-example')
    expect(screen.getByRole('link', {name:/Talk to someone at answerLoops/})).toHaveAttribute('href','https://cal.com/answerloops/15min')
    expect(fetch).not.toHaveBeenCalled()
  })

})
