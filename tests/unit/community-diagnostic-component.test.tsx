// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CommunityDiagnostic } from '@/components/marketing/community-diagnostic'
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
  render(<CommunityDiagnostic startHref="/login" leadEnabled />)
  return fetch
}
function submit(platform = 'discourse') {
  fireEvent.change(screen.getByRole('combobox', { name: 'Community platform' }), { target: { value: platform } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Analysis period' }), { target: { value: '60d' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Public community URL' }), { target: { value: communityUrl } })
  fireEvent.submit(document.querySelector('#diagnostic-form')!)
}
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
describe('community support report', () => {
  it('defaults to 90 days, shows deterministic metrics, and never renders a draft', async () => {
    const fetch = setup()
    const period = screen.getByRole('combobox', { name: 'Analysis period' })
    expect(period).toHaveValue('90d')
    expect(period).toHaveTextContent('30 days60 days90 days')
    submit()
    const card = await screen.findByRole('article', { name: 'Community support report card' })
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
  it('keeps feedback and lead capture available for an ungraded platform', async () => {
    setup({ grade: null, within24h: 0, after24h: 0, noPublicReply: 0, eligible: 0, unknown: 0, medianFirstReplyMinutes: null, windowsRead: 0, classificationUnknown: 0 })
    submit('other')
    const card = await screen.findByRole('article', { name: 'Community support report card' })
    expect(card).toHaveTextContent('There isn’t enough reliable evidence to assign a grade.')
    expect(screen.getByRole('link', { name: 'Request platform support by email' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Email my report card' })).toBeVisible()
  })
  it('withholds the score when classification cannot identify support questions', async () => {
    setup({ grade: null, eligible: 0, within24h: 0, after24h: 0, noPublicReply: 0, unknown: 0, medianFirstReplyMinutes: null, classificationUnknown: 15 })
    submit()
    const card = await screen.findByRole('article', { name: 'Community support report card' })
    expect(card).toHaveTextContent('Some posts could not be reliably identified as support questions.')
    expect(card).toHaveTextContent('Support intent could not be determined for 15 sampled posts.')
    expect(within(card).queryByText('Received a first public reply within 24 hours')).toBeNull()
  })
  it('sends a report-only request with the report metrics', async () => {
    const fetch = setup()
    submit()
    await screen.findByRole('article', { name: 'Community support report card' })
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
    await screen.findByRole('article', { name: 'Community support report card' })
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
    await screen.findByRole('article', { name: 'Community support report card' })
    fireEvent.click(screen.getByRole('button', { name: 'View evidence & grading criteria' }))
    expect(screen.getByText('We use the answerLoops 24-hour response target, not an industry average.')).toBeVisible()
    expect(screen.getByText('No verified question examples are available for this sample.')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: 'Back to report card' }))
    expect(screen.getByRole('article', { name: 'Community support report card' })).toBeVisible()
  })
  it('offers a calculator to private communities without running a public assessment', async () => {
    const fetch=setup()
    fireEvent.click(screen.getByRole('button', {name:'Private community? Estimate support time instead'}))
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Support questions per month' }), { target: { value: '500' } })
    fireEvent.click(screen.getByRole('button', { name: 'Calculate time savings' }))
    expect(screen.getByText('30 hrs/mo')).toBeVisible()
    expect(screen.getByRole('link', {name:/See a sample reviewed answer/})).toHaveAttribute('href','/support-example')
    expect(screen.getByRole('link', {name:/Talk to someone at answerLoops/})).toHaveAttribute('href','https://dub.sh/talk-to-us')
    expect(fetch).not.toHaveBeenCalled()
  })

})
