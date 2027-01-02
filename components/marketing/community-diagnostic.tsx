'use client'

import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowRight, LoaderCircle, MessageCircle, ShieldCheck } from 'lucide-react'
import Link from 'next/link'
import { track } from '@/lib/analytics/events'
import { diagnosticCommunityProperties } from '@/lib/marketing/diagnostic/analytics'
import { BOOKING_URL } from '@/lib/site'
import type { DiagnosticReportPlatform, DiagnosticProgress, DiagnosticResult, ReportPeriod, ResponseReport } from '@/lib/marketing/diagnostic/types'
import { createDiagnosticAgent, type DiagnosticAgentState } from './diagnostic-agent'

import { CommunityResponseReport, CommunityReportEvidence, reportConnectionLabel, REPORT_PERIODS } from './community-response-report'

type Estimate = { questions: number; coverage: number; manual: number; review: number }
const ESTIMATE_FIELDS = [
  { key: 'questions', label: 'Support questions per month', unit: '', max: 1000000, step: 1 },
  { key: 'manual', label: 'Minutes to research and write a reply', unit: 'min', max: 480, step: 0.1 },
  { key: 'coverage', label: 'Questions your guides can answer', unit: '%', max: 100, step: 1 },
  { key: 'review', label: 'Minutes to review an answerLoops draft', unit: 'min', max: 480, step: 0.1 },
] as const
const initialEstimate = { questions: '', manual: '8', coverage: '60', review: '2' }
const hours = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const noSubscription = () => () => {}
type CommunityPlatform = DiagnosticReportPlatform | ''

function feedbackEmail(communityUrl: string) {
  let publicLink = ''
  try {
    const url = new URL(communityUrl.trim())
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
      publicLink = url.origin + url.pathname
    }
  } catch {
    // A public URL is optional when requesting support for a platform.
  }
  const subject = encodeURIComponent('Community platform request')
  const body = encodeURIComponent(`Platform:\nPublic community link: ${publicLink}\n\nWhat would you like answerLoops to help you do?\n`)
  return `mailto:hello@answerloops.com?subject=${subject}&body=${body}`
}

export function CommunityDiagnostic({ startHref, forumConnectHref = '/integrations?tab=discourse', leadEnabled = false }: { startHref?: string; forumConnectHref?: string; leadEnabled?: boolean } = {}) {
  const activeRun = useRef<ReturnType<typeof createDiagnosticAgent> | null>(null)
  const diagnosticRunId = useRef<string | undefined>(undefined)
  const bodyRef = useRef<HTMLDivElement>(null)
  const ready = useSyncExternalStore(noSubscription, () => true, () => false)
  const [platform, setPlatform] = useState<CommunityPlatform>('')
  const [communityUrl, setCommunityUrl] = useState('')
  const [period, setPeriod] = useState<ReportPeriod>('90d')
  const [progress, setProgress] = useState<DiagnosticProgress[]>([])
  const [result, setResult] = useState<DiagnosticResult | null>(null)
  const [pending, setPending] = useState(false)
  const [moreReportBelow, setMoreReportBelow] = useState(false)
  const [error, setError] = useState('')
  const [email, setEmail] = useState('')
  const [leadStatus, setLeadStatus] = useState<'idle'|'sending'|'sent'|'partial'|'error'>('idle')
  const [panel, setPanel] = useState<'report'|'evidence'|'estimate'|'savings'|'email'>('report')
  const [privateEstimate, setPrivateEstimate] = useState(false)
  const [followUp, setFollowUp] = useState(false)
  const [inputs, setInputs] = useState(initialEstimate)
  const validEstimate = ESTIMATE_FIELDS.every(({key,max,step}) => inputs[key].trim() !== '' && Number.isFinite(Number(inputs[key])) && Number(inputs[key]) >= 0 && Number(inputs[key]) <= max && (step !== 1 || Number.isInteger(Number(inputs[key]))))
  const estimate: Estimate | undefined = validEstimate ? {questions:Number(inputs.questions),coverage:Number(inputs.coverage),manual:Number(inputs.manual),review:Number(inputs.review)} : undefined
  const currentHours = estimate ? estimate.questions * estimate.manual / 60 : null
  const savings = estimate ? estimate.questions * estimate.coverage / 100 * (estimate.manual - estimate.review) / 60 : null
  useEffect(() => {
    bodyRef.current?.scrollTo?.({top:0})
    const heading = bodyRef.current?.querySelector<HTMLElement>('h3')
    heading?.focus({preventScroll:true})
    if (panel === 'report') heading?.scrollIntoView?.({block:'nearest'})
  }, [panel])

  useEffect(() => () => {
    const agent = activeRun.current
    activeRun.current = null
    agent?.abortRun()
  }, [])

  function resetResult() {
    diagnosticRunId.current = undefined
    setResult(null)
    setProgress([])
    setError('')
    setEmail('')
    setLeadStatus('idle')
    setPanel('report')
    setPrivateEstimate(false)
    setFollowUp(false)
    setInputs(initialEstimate)
    bodyRef.current?.scrollTo?.({ top: 0 })
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (activeRun.current || !platform) return
    const input = { intent: 'report' as const, platform, communityUrl: communityUrl.trim(), period }
    if (!input.communityUrl) {
      setError('Enter a public community URL.')
      return
    }

    const agent = createDiagnosticAgent()
    activeRun.current = agent
    resetResult()
    const runId = globalThis.crypto?.randomUUID?.()
    diagnosticRunId.current = runId
    const analytics = {
      platform: input.platform,
      period: input.period,
      ...diagnosticCommunityProperties(input.communityUrl),
      ...(runId && { diagnostic_run_id: runId }),
    }
    track('diagnostic_report_started', { properties: analytics })
    setPending(true)
    try {
      await agent.runAgent({ forwardedProps: { diagnosticInput: input } }, {
        onStateChanged: ({ state }) => {
          if (activeRun.current === agent) setProgress((state as DiagnosticAgentState).progress)
        },
      })
      if (activeRun.current !== agent) return
      const state = agent.state as DiagnosticAgentState
      if (state.error) throw new Error(state.error)
      const report = state.result?.responseReport
      if (!report) throw new Error('The preview was interrupted. Please try again.')
      setResult(state.result)
      track('diagnostic_report_completed', {
        properties: {
          ...analytics,
          measured_questions: report.within24h + report.after24h + report.noPublicReply,
          incomplete: Boolean(state.result?.incomplete || report.windowsRead < report.windowsRequested),
          graded: report.grade !== null,
        },
      })
    } catch (err) {
      if (activeRun.current === agent) {
        track('diagnostic_report_failed', { properties: analytics })
        setError(err instanceof Error ? err.message : 'The preview is temporarily unavailable. Please try again.')
      }
    } finally {
      if (activeRun.current === agent) {
        activeRun.current = null
        setPending(false)
        bodyRef.current?.scrollTo?.({ top: 0 })
      }
    }
  }

  function openEvidence() {
    if (diagnosticRunId.current) {
      track('diagnostic_evidence_opened', { properties: { diagnostic_run_id: diagnosticRunId.current } })
    }
    setPanel('evidence')
  }

  function calculateSavings() {
    if (!estimate) return
    track('diagnostic_estimate_calculated', {
      properties: {
        private_community: privateEstimate,
        ...(diagnosticRunId.current && { diagnostic_run_id: diagnosticRunId.current }),
      },
      consentedProperties: {
        monthly_questions: estimate.questions,
        guide_coverage_percent: estimate.coverage,
        manual_minutes: estimate.manual,
        review_minutes: estimate.review,
      },
    })
    setPanel('savings')
  }

  const reportCard = result?.responseReport ?? progress.find(item => item.stage === 'report')?.report
  const isReportBody = panel === 'report' && Boolean(reportCard)
  useEffect(() => {
    const body = bodyRef.current
    if (!isReportBody || !body) return
    function updateScrollCue() {
      if (!body) return
      setMoreReportBelow(body.scrollHeight - body.clientHeight - body.scrollTop > 2)
    }
    updateScrollCue()
    body.addEventListener('scroll', updateScrollCue, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(updateScrollCue)
    observer?.observe(body)
    if (body.firstElementChild) observer?.observe(body.firstElementChild)
    window.addEventListener('resize', updateScrollCue)
    return () => {
      observer?.disconnect()
      body.removeEventListener('scroll', updateScrollCue)
      window.removeEventListener('resize', updateScrollCue)
    }
  }, [isReportBody, reportCard])

  function scrollReport() {
    const body = bodyRef.current
    if (!body) return
    body.focus({ preventScroll: true })
    body.scrollBy({ top: Math.max(1, Math.floor(body.clientHeight * 0.8)) })
  }

  const connection = reportConnectionLabel(reportCard?.supportLocation)
  const showForumSetup = panel === 'report' && !pending && Boolean(reportCard?.forumAccess)
  const reportTrialHref = panel === 'report' && connection ? startHref : undefined
  const status = 'Reading public questions and replies…'
  useEffect(() => {
    if (result && !pending) {
      const heading = bodyRef.current?.querySelector<HTMLElement>('#response-report-title')
      heading?.focus({preventScroll:true})
      heading?.scrollIntoView?.({block:'nearest'})
    }
  }, [result,pending])

  async function requestReview(event: FormEvent<HTMLFormElement>, report: ResponseReport) {
    event.preventDefault()
    if (leadStatus === 'sending' || leadStatus === 'sent' || leadStatus === 'partial' || !email.trim()) return
    setLeadStatus('sending')
    try {
      const response = await fetch('/api/community-diagnostic-lead', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: email.trim(), consent: true, followUp, platform: platform === 'github' ? 'GitHub' : platform === 'discourse' ? 'Discourse' : 'Other',
          communityUrl: report.sourceUrl, review: 'no-question', sampled: report.threadsRead,
          ...(estimate ? { estimate } : {}),
          report: { period: report.period, eligible: report.eligible, within24h: report.within24h,
            after24h: report.after24h, noPublicReply: report.noPublicReply, unknown: report.unknown, classificationUnknown: report.classificationUnknown,
            grade: report.grade, medianFirstReplyMinutes: report.medianFirstReplyMinutes,
            supportChannel: report.supportLocation?.channel,
            publicIssueSample: report.publicIssueSample && {
              issuesRead: report.publicIssueSample.issuesRead,
              historiesChecked: report.publicIssueSample.historiesChecked,
              issuesWithReply: report.publicIssueSample.issuesWithReply,
              noPublicReply: report.publicIssueSample.noPublicReply,
              medianFirstReplyMinutes: report.publicIssueSample.medianFirstReplyMinutes,
            },
          },
        }),
      })
      const body = await response.json()
      if (!response.ok || !body.ok) throw new Error('Request failed')
      setLeadStatus(body.confirmationSent === true ? 'sent' : 'partial')
    } catch { setLeadStatus('error') }
  }

  return (
    <section id="community-diagnostic" className={`community-diagnostic scroll-mt-24${reportCard || privateEstimate ? ' diagnostic-paged' : ''}`} aria-labelledby="diagnostic-title" data-panel={panel}>
      <div className="diagnostic-heading">
        <div className="diagnostic-heading-icon"><MessageCircle size={22} aria-hidden="true" /></div>
        <div>
          <h2 id="diagnostic-title">How fast does your community reply?</h2>
          <p>See how long people wait for a first reply in your public community.</p>
        </div>
      </div>

      <div
        className="diagnostic-body ph-no-capture"
        ref={bodyRef}
        id={isReportBody ? 'diagnostic-report-scroll' : undefined}
        role={isReportBody ? 'region' : undefined}
        aria-labelledby={isReportBody ? 'response-report-title' : undefined}
        tabIndex={isReportBody ? 0 : undefined}
      >
        {pending || result || reportCard || privateEstimate ? (
          <div className="diagnostic-results" aria-live="polite">
            {reportCard && panel === 'report' && <CommunityResponseReport report={reportCard} onEvidence={openEvidence} />}
            {reportCard && panel === 'evidence' && <CommunityReportEvidence report={reportCard} />}
            {pending && <output className="diagnostic-progress-current">
              <LoaderCircle className="diagnostic-spinner" size={22} aria-hidden="true" />
              <strong>{status}</strong>
            </output>}
            {error && <p className="diagnostic-error" role="alert">{error}</p>}
            {(reportCard || privateEstimate) && !pending && panel === 'estimate' && (
              <section className="diagnostic-ticket diagnostic-workload" aria-labelledby="diagnostic-workload-title">
                <h3 id="diagnostic-workload-title" tabIndex={-1}>Estimate your support workload</h3>
                <p>{privateEstimate ? 'No access to your private community is needed. Estimate your monthly support volume and adjust the example assumptions.' : 'Waiting time isn’t staff work time. Enter your own monthly volume and adjust the example assumptions.'}</p>
                <div className="diagnostic-estimate-fields">
                  {ESTIMATE_FIELDS.map(({key,label,unit,max,step}) => (
                    <label className="diagnostic-field" key={key}>
                      <span>{label}{unit ? ` (${unit})` : ''}</span>
                      <input type="number" inputMode={step === 1 ? 'numeric' : 'decimal'} min={0} max={max} step={step} value={inputs[key]} placeholder={key === 'questions' ? 'Enter volume' : undefined} onChange={event => setInputs(previous => ({...previous,[key]:event.target.value}))} />
                    </label>
                  ))}
                </div>
                <p className="diagnostic-report-sample">{privateEstimate ? 'No connection or member data needed. Not sure about volume? Use last month’s count or a rough estimate.' : 'The report is a sample, not your total monthly question volume.'}</p>
              </section>
            )}
            {(reportCard || privateEstimate) && !pending && panel === 'savings' && estimate && currentHours !== null && savings !== null && (
              <section className="diagnostic-ticket diagnostic-workload" aria-labelledby="diagnostic-savings-title">
                <h3 id="diagnostic-savings-title" tabIndex={-1}>Get your team’s time back</h3>
                <div className="diagnostic-savings-total"><span>{savings < 0 ? 'Estimated additional time' : 'Potential team time reclaimed'}</span><strong>{hours.format(Math.abs(savings))} hrs/mo</strong><span>{hours.format(Math.abs(savings)*12)} hrs/year</span></div>
                <dl className="diagnostic-report-counts">
                  <div><dt>Current support workload</dt><dd>{hours.format(currentHours)} hrs/mo</dd></div>
                  <div><dt>With answerLoops</dt><dd>{hours.format(currentHours-savings)} hrs/mo</dd></div>
                </dl>
                <p className="diagnostic-report-sample">Illustrative estimate, not measured savings. Only questions covered by your guides use the draft-review time.</p>
                <p className="diagnostic-report-sample">Connect a supported channel and add your guides; automatic replies are off by default.</p>
                <div className="diagnostic-proof-links">
                  {privateEstimate && <a href="/docs/integrations" target="_blank" rel="noopener noreferrer" className="diagnostic-text-button">Check whether your platform is supported ↗</a>}
                  <a href="/support-example" target="_blank" rel="noopener noreferrer" className="diagnostic-text-button">See a sample reviewed answer ↗</a>
                  <a href={BOOKING_URL} target="_blank" rel="noopener noreferrer" className="diagnostic-text-button">Talk to someone at answerLoops ↗</a>
                  <a href="mailto:hello@answerloops.com?subject=Community%20support%20question" className="diagnostic-text-button">Email the team</a>
                </div>
              </section>
            )}
            {reportCard && !pending && leadEnabled && panel === 'email' && (
              <div className="diagnostic-ticket diagnostic-lead">
                <h3 tabIndex={-1}>Keep your report card</h3>
                {leadStatus === 'sent' ? <p role="status">Your report card is on its way to your inbox.</p> : leadStatus === 'partial' ? <p role="status">{followUp ? 'We received your personal review request, but couldn’t send the report email. We’ll follow up personally.' : 'We couldn’t send the report email. You can still view your report card here.'}</p> :
                  <form id="diagnostic-email-form" className="diagnostic-form" onSubmit={event => requestReview(event, reportCard)}>
                    <p>Get a copy of your assessment{estimate ? ' and time estimate' : ''} by email.</p>
                    <label className="diagnostic-field" htmlFor="diagnostic-email">Your email address</label>
                    <input id="diagnostic-email" type="email" required maxLength={254} value={email} onChange={event => setEmail(event.target.value)} disabled={leadStatus === 'sending'} placeholder="you@example.com" className="w-full min-w-0 rounded-md border p-2" />
                    {leadStatus === 'error' && <p role="alert">We couldn't send your request. Please try again.</p>}
                    <small>We'll send your report. No newsletter subscription.</small>
                    <label className="diagnostic-opt-in"><input type="checkbox" checked={followUp} onChange={event => setFollowUp(event.target.checked)} disabled={leadStatus === 'sending'} /> I’d like the answerLoops team to review my report and follow up by email.</label>
                    <a href={BOOKING_URL} target="_blank" rel="noopener noreferrer" className="diagnostic-text-button">Talk to someone at answerLoops ↗</a>
                <a href="mailto:hello@answerloops.com?subject=Community%20support%20question" className="diagnostic-text-button">Email the team</a>
                  </form>}
              </div>
            )}

          </div>
        ) : (
          <form id="diagnostic-form" className="diagnostic-form" onSubmit={submit}>
            <div className="diagnostic-field">
              <label htmlFor="diagnostic-platform">Community platform</label>
              <select id="diagnostic-platform" disabled={!ready} required value={platform} onChange={event => { setPlatform(event.target.value as CommunityPlatform); setError('') }}>
                <option value="" disabled>Choose your platform</option>
                <option value="github">GitHub</option>
                <option value="discourse">Discourse</option>
                <option value="other">Another platform</option>
              </select>
              <small>Public report: GitHub, Discourse, or another public community. <Link href="/docs/integrations" className="underline underline-offset-2">View all product integrations</Link></small>
            </div>
            <div className="diagnostic-field">
              <label htmlFor="diagnostic-community">Public community URL</label>
              <input id="diagnostic-community" type="url" disabled={!ready} required maxLength={1000} value={communityUrl} onChange={event => setCommunityUrl(event.target.value)} placeholder={platform === 'github' ? 'https://github.com/owner/repository' : 'https://community.example.com'} />
            </div>
            <div className="diagnostic-field">
              <label htmlFor="diagnostic-period">Analysis period</label>
              <select id="diagnostic-period" disabled={!ready} value={period} onChange={event => setPeriod(event.target.value as ReportPeriod)}>
                {Object.entries(REPORT_PERIODS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </div>
            {platform === 'other' && <p className="diagnostic-note">We can grade platforms with supported, measurable public reply history. If we can’t read the history, you can request support for your platform.</p>}
            {error && <p className="diagnostic-error" role="alert">{error}</p>}
          </form>
        )}
      </div>

      <div className="diagnostic-footer">
        {isReportBody && moreReportBelow && <button
          type="button"
          className="diagnostic-scroll-cue"
          aria-controls="diagnostic-report-scroll"
          onClick={scrollReport}
        >
          <ArrowDown size={16} aria-hidden="true" /> Scroll for more
        </button>}
        {result || reportCard && !pending || privateEstimate ? (
          <>
            {showForumSetup && <>
              <p id="diagnostic-forum-setup-context" className="diagnostic-report-sample">If you administer this forum, you can connect it from your answerLoops workspace.</p>
              <a href={forumConnectHref} className="diagnostic-cta" aria-describedby="diagnostic-forum-setup-context">Connect my forum <ArrowRight size={17} aria-hidden="true" /></a>
            </>}
            {reportTrialHref && !showForumSetup && <>
              <p id="diagnostic-trial-context" className="diagnostic-report-sample">If you manage a {connection}, you can connect it to answerLoops.</p>
              <a href={reportTrialHref} className="diagnostic-cta" aria-describedby="diagnostic-trial-context">Start your free trial <ArrowRight size={17} aria-hidden="true" /></a>
            </>}
            {(panel === 'report' || panel === 'evidence') && !reportTrialHref && !showForumSetup && <button type="button" className="diagnostic-cta" onClick={() => setPanel('estimate')}>Show my estimated time spent <ArrowRight size={17} aria-hidden="true" /></button>}
            {panel === 'estimate' && <button type="button" className="diagnostic-cta" disabled={!estimate} onClick={calculateSavings}>Calculate time savings <ArrowRight size={17} aria-hidden="true" /></button>}
            {panel === 'savings' && startHref && <a href={startHref} className="diagnostic-cta">Start your free 14-day trial <ArrowRight size={17} aria-hidden="true" /></a>}
            {panel === 'email' && (leadStatus === 'sent' || leadStatus === 'partial' ? (startHref && <a href={startHref} className="diagnostic-cta">Start your free 14-day trial <ArrowRight size={17} aria-hidden="true" /></a>) : <button form="diagnostic-email-form" type="submit" className="diagnostic-cta" disabled={leadStatus === 'sending'}>{leadStatus === 'sending' ? 'Sending…' : 'Email my report card'}</button>)}
            <div className="diagnostic-result-links">
              {showForumSetup && reportTrialHref && <a href={reportTrialHref} className="diagnostic-text-button">Start your free trial</a>}
              {(reportTrialHref || showForumSetup) && <button type="button" className="diagnostic-text-button" onClick={() => setPanel('estimate')}>Show my estimated time spent</button>}
              {panel === 'report' && <button type="button" className="diagnostic-text-button" onClick={resetResult}><ArrowLeft size={14} aria-hidden="true" /> Analyze another community</button>}
              {panel === 'evidence' && <button type="button" className="diagnostic-text-button" onClick={() => setPanel('report')}><ArrowLeft size={14} aria-hidden="true" /> Back to report card</button>}
              {panel === 'estimate' && <button type="button" className="diagnostic-text-button" onClick={() => privateEstimate ? resetResult() : setPanel('report')}><ArrowLeft size={14} aria-hidden="true" /> {privateEstimate ? 'Back to assessment' : 'Back to report card'}</button>}
              {panel === 'savings' && <button type="button" className="diagnostic-text-button" onClick={() => setPanel('estimate')}><ArrowLeft size={14} aria-hidden="true" /> Edit assumptions</button>}
              {panel === 'email' && <button type="button" className="diagnostic-text-button" onClick={() => setPanel(estimate ? 'savings' : 'report')}><ArrowLeft size={14} aria-hidden="true" /> Back to results</button>}
              {leadEnabled && reportCard && (panel === 'report' || panel === 'savings') && <button type="button" className="diagnostic-text-button" onClick={() => setPanel('email')}>Email my report card</button>}
            </div>
          </>
        ) : (
          <>
            <button className="diagnostic-cta diagnostic-cta-secondary" type="submit" form="diagnostic-form" disabled={!ready || pending}>
              {pending ? 'Analyzing your community…' : 'Get my response report'} {pending ? <LoaderCircle className="diagnostic-spinner" size={17} aria-hidden="true" /> : <ArrowRight size={17} aria-hidden="true" />}
            </button>
            {!pending && <button type="button" className="diagnostic-text-button" onClick={() => {setPrivateEstimate(true);setPanel('estimate')}}>Private community? Estimate support time instead</button>}
          </>
        )}
        {platform === 'other' && <a className="diagnostic-text-button" href={feedbackEmail(communityUrl)}>Request platform support by email</a>}
        <small><ShieldCheck size={15} aria-hidden="true" /> Free assessment. No sign-up required. Nothing is posted to your community.</small>
      </div>
    </section>
  )
}
