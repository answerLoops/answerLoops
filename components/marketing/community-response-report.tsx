import type { ReportIssueSample, ReportPeriod, ReportSupportLocation, ResponseReport } from '@/lib/marketing/diagnostic/types'

export const REPORT_PERIODS: Record<ReportPeriod, string> = { '30d': '30 days', '60d': '60 days', '90d': '90 days' }

const BENCHMARK = [
  ['A', '90% or more', 'Highly responsive'],
  ['B', '80% to under 90%', 'Consistently responsive'],
  ['C', '70% to under 80%', 'Room for improvement'],
  ['D', '60% to under 70%', 'Significant delays'],
  ['F', 'Under 60%', 'Substantial response gap'],
] as const

const date = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
const timestamp = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
const percentage = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 })

const sourceNames = { github: 'GitHub', discourse: 'Discourse', 'stack-exchange': 'Stack Exchange' } as const
const connectionLabels: Record<ReportSupportLocation['channel'], string> = {
  Discord: 'Discord server', Slack: 'Slack workspace', Circle: 'Circle community', Telegram: 'Telegram group',
  Email: 'support inbox', 'Google Chat': 'Google Chat space',
}

export function reportConnectionLabel(support: ReportSupportLocation | undefined) {
  return support && Object.hasOwn(connectionLabels, support.channel) ? connectionLabels[support.channel] : undefined
}

function httpsLink(value: string | undefined) {
  if (!value) return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && !url.username && !url.password) return url.href
  } catch { /* A missing or invalid source cannot be a link. */ }
}

function reportCommunityName(sourceUrl: string) {
  const link = httpsLink(sourceUrl)
  if (!link) return 'Community'

  const url = new URL(link)
  const hostname = url.hostname.replace(/^www\./i, '')
  if (hostname !== 'github.com') return hostname

  const [owner, repository] = url.pathname.split('/').filter(Boolean)
  return repository || owner || hostname
}

function firstReplyDuration(minutes: number | null) {
  if (minutes === null) return 'Unavailable'
  if (minutes < 60) return `${Math.round(minutes)} min`
  if (minutes < 1440) return `${(minutes / 60).toFixed(1)} hrs`
  return `${(minutes / 1440).toFixed(1)} days`
}

function IssueSample({ sample }: { sample: ReportIssueSample }) {
  const link = httpsLink(sample.sourceUrl)
  return (
    <section aria-labelledby="diagnostic-issue-sample-title">
      <h4 id="diagnostic-issue-sample-title" className="font-semibold">Public GitHub issue sample</h4>
      <p className="diagnostic-report-sample">
        {sample.issuesRead} public issues read · {sample.historiesChecked} reply histories verified · {sample.issuesWithReply} with a first public reply.
      </p>
      {sample.issuesWithReply > 0
        ? <p>Median first public reply: <strong>{firstReplyDuration(sample.medianFirstReplyMinutes)}</strong>.</p>
        : <p>First reply timing is unavailable for this issue sample.</p>}
      {sample.noPublicReply > 0 && <p className="diagnostic-report-sample">{sample.noPublicReply} issues with no public reply observed.</p>}
      {link && <a className="diagnostic-source-link" href={link} target="_blank" rel="noreferrer">View public issues</a>}
    </section>
  )
}

export function CommunityResponseReport({ report, onEvidence }: { report: ResponseReport; onEvidence: () => void }) {
  const measured = report.within24h + report.after24h + report.noPublicReply
  const missed = report.after24h + report.noPublicReply
  const needed = Math.max(0, Math.ceil(measured * 9 / 10) - report.within24h)
  const median = report.medianFirstReplyMinutes
  const connection = reportConnectionLabel(report.supportLocation)
  const support = connection ? report.supportLocation : undefined
  const supportSource = httpsLink(support?.sourceUrl)
  const sampledSource = report.sampledSource && sourceNames[report.sampledSource]
  const example = report.examples.find(question => httpsLink(question.url))
  const exampleReplyMinutes = example?.firstReplyAt
    ? (Date.parse(example.firstReplyAt) - Date.parse(example.postedAt)) / 60_000
    : null
  const forum = report.forumAccess
  const forumLink = httpsLink(forum?.url)
  const githubFallback = Boolean(forumLink && report.sampledSource === 'github')
  return (
    <article className="diagnostic-ticket diagnostic-report" aria-labelledby="response-report-title">
      <div>
        <h3 id="response-report-title" tabIndex={-1}>{reportCommunityName(report.sourceUrl)} support report card</h3>
        <p>{REPORT_PERIODS[report.period]} · {date.format(new Date(report.startAt))}–{date.format(new Date(report.endAt))} UTC</p>
        <div className="diagnostic-result-links">
          <button type="button" className="diagnostic-text-button diagnostic-evidence-link" onClick={onEvidence}>View evidence &amp; grading criteria</button>
          <a className="diagnostic-text-button diagnostic-evidence-link" href="mailto:hello@answerloops.com?subject=Community%20report%20question">Contact us</a>
        </div>
      </div>
      {forum && forumLink && <section aria-labelledby="diagnostic-public-forum-title">
        <h4 id="diagnostic-public-forum-title" className="font-semibold">
          {forum.state === 'blocked' ? 'Public forum access is blocked' : 'Public forum could not be measured'}
        </h4>
        <p>{forum.state === 'blocked'
          ? 'The public forum blocked automated requests, so we couldn’t measure its response times.'
          : 'We found a public forum, but couldn’t verify its response times in this report.'}</p>
        <a href={forumLink} target="_blank" rel="noreferrer" className="diagnostic-source-link">Visit the support forum</a>
      </section>}
      {support && <section aria-labelledby="diagnostic-private-support-title">
        <h4 id="diagnostic-private-support-title" className="font-semibold">Private support history · {support.channel}</h4>
        <p>{support.evidence === 'official'
          ? `The project lists ${support.channel} as a support channel. Viewing those conversations requires access.`
          : `Viewing conversations from this ${support.channel} link requires access.`}</p>
        {supportSource && <a className="diagnostic-source-link" href={supportSource} target="_blank" rel="noreferrer">View the project’s support information</a>}
      </section>}
      {report.threadsRead > 0 && <p className="diagnostic-report-sample">
        We sampled {report.eligible} public support {report.eligible === 1 ? 'question' : 'questions'}{sampledSource && <> from {sampledSource}</>} after reviewing {report.threadsRead} {report.threadsRead === 1 ? 'thread' : 'threads'}.{' '}
        We verified reply history for {measured} {measured === 1 ? 'question' : 'questions'}.
      </p>}
      {example && <section aria-labelledby="diagnostic-example-title">
        <h4 id="diagnostic-example-title" className="font-semibold">{exampleReplyMinutes === null ? 'Public question with no observed reply' : 'Slowest measured first reply'}</h4>
        <a className="diagnostic-source-link max-w-full wrap-anywhere" href={httpsLink(example.url)} target="_blank" rel="noreferrer">{example.title}</a>
        <p>{exampleReplyMinutes === null ? 'No public reply observed.' : <>First public reply after {firstReplyDuration(exampleReplyMinutes)}.</>}</p>
      </section>}
      {!report.grade && <p>There isn’t enough reliable evidence to assign a grade. {report.windowsRead === 0 && !forumLink && (support ? 'We couldn’t measure reply times from public threads for this period.' : 'We couldn’t read the public community history for this report.')} {Boolean(report.classificationUnknown) && 'Some posts could not be reliably identified as support questions.'}</p>}
      {measured > 0 && (
        <>
          {report.grade && <div className="diagnostic-report-score">
            <div className="diagnostic-grade-mark"><span>{githubFallback ? 'Public GitHub support grade' : 'Support grade'}</span><strong aria-label={`Response grade ${report.grade}`}>{report.grade}</strong><span>{BENCHMARK.find(([grade]) => grade === report.grade)?.[2]}</span></div>
            <div className="diagnostic-grade-rate"><b>{percentage.format(report.within24h / measured)}</b><br />Received a first public reply within 24 hours</div>
          </div>}
          <dl className="diagnostic-report-counts">
            <div><dt>Questions measured</dt><dd>{measured}</dd></div>
            <div><dt>Median first reply</dt><dd>{median == null ? 'Not available' : firstReplyDuration(median)}</dd></div>
            <div><dt>Within 24 hours</dt><dd>{report.within24h}</dd></div>
            <div><dt>After 24 hours</dt><dd>{report.after24h}</dd></div>
            <div><dt>No public reply observed</dt><dd>{report.noPublicReply}</dd></div>
          </dl>
          <div className="flex h-3 overflow-hidden rounded-full" aria-hidden="true">
            <span className="bg-emerald-600" style={{ width: `${report.within24h / measured * 100}%` }} />
            <span className="bg-amber-500" style={{ width: `${report.after24h / measured * 100}%` }} />
            <span className="bg-rose-600" style={{ width: `${report.noPublicReply / measured * 100}%` }} />
          </div>
          <p className="diagnostic-report-meaning">{missed ? <>{missed} of {measured} measured questions missed the 24-hour target. {report.grade && needed > 0 && <>{needed} more timely {needed === 1 ? 'reply' : 'replies'} would have earned an A in this sample.</>}</> : 'Every measured question met the 24-hour target.'}</p>
          {report.grade === 'A' && <p>Keep your response standard high as your community grows.</p>}
        </>
      )}
      <p className="diagnostic-report-sample">
        {report.fixture ? 'Local test fixture · ' : ''}Date-based public sample · {report.windowsRead} of {report.windowsRequested} date windows read.
        {Boolean(report.classificationUnknown) && <> Support intent could not be determined for {report.classificationUnknown} sampled posts.</>}
        {report.unknown > 0 && <> Reply timing was unavailable for {report.unknown} {report.unknown === 1 ? 'question' : 'questions'}. {report.unknown === 1 ? 'It was' : 'They were'} excluded from the grade.</>}
      </p>
      {report.publicIssueSample && <IssueSample sample={report.publicIssueSample} />}
      {support && <p>answerLoops supports private {support.channel === 'Email' ? 'support inboxes' : `${support.channel} communities`}.</p>}
    </article>
  )
}

export function CommunityReportEvidence({ report }: { report: ResponseReport }) {
  return (
    <section className="diagnostic-ticket diagnostic-evidence-panel" aria-labelledby="report-evidence-title">
      <h3 id="report-evidence-title" tabIndex={-1}>Evidence &amp; grading criteria</h3>
      <p>We use the answerLoops 24-hour response target, not an industry average.</p>
      <ul className="diagnostic-report-benchmark">
        {BENCHMARK.map(([grade, range, description]) => <li key={grade}><strong>{grade}</strong> {range} · {description}</li>)}
      </ul>
      <h4>Verified public question examples</h4>
      {report.examples.length ? <>
        <p>Up to 3 examples from the sample, prioritizing late and unanswered threads. Open the original pages to verify.</p>
        <ul className="diagnostic-report-examples">
          {report.examples.map(example => (
            <li key={example.url}>
              <a className="diagnostic-source-link" href={example.url} target="_blank" rel="noreferrer">{example.title}</a>
              <p>Posted {timestamp.format(new Date(example.postedAt))} UTC · {example.firstReplyAt ? `First reply ${timestamp.format(new Date(example.firstReplyAt))} UTC` : 'No public reply observed'}</p>
            </li>
          ))}
        </ul>
      </> : <p>No verified question examples are available for this sample.</p>}
      <details className="diagnostic-evidence">
        <summary>How we measure the sample</summary>
        <p>The grade uses measured support questions at least 24 hours old. The clock stops at the first public reply from another person, excluding identifiable bots and self-replies. A public reply is not necessarily a staff response or successful resolution.</p>
        <p>A grade needs at least 8 measured questions across two date windows and measurable histories for at least 75% of sampled support questions and posts whose support intent is uncertain. The median includes only measured questions with a public reply.</p>
      </details>
    </section>
  )
}
