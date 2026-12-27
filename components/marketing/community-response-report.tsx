import type { ReportPeriod, ResponseReport } from '@/lib/marketing/diagnostic/types'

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

export function CommunityResponseReport({ report, onEvidence }: { report: ResponseReport; onEvidence: () => void }) {
  const measured = report.within24h + report.after24h + report.noPublicReply
  const missed = report.after24h + report.noPublicReply
  const needed = Math.max(0, Math.ceil(measured * 9 / 10) - report.within24h)
  const median = report.medianFirstReplyMinutes
  return (
    <article className="diagnostic-ticket diagnostic-report" aria-labelledby="response-report-title">
      <div>
        <h3 id="response-report-title" tabIndex={-1}>Community support report card</h3>
        <p>{REPORT_PERIODS[report.period]} · {date.format(new Date(report.startAt))}–{date.format(new Date(report.endAt))} UTC</p>
        <div className="diagnostic-result-links">
          <button type="button" className="diagnostic-text-button diagnostic-evidence-link" onClick={onEvidence}>View evidence &amp; grading criteria</button>
          <a className="diagnostic-text-button diagnostic-evidence-link" href="mailto:hello@answerloops.com?subject=Community%20report%20question">Contact us</a>
        </div>
      </div>
      {!report.grade && <p>There isn’t enough reliable evidence to assign a grade. {report.windowsRead === 0 && 'We couldn’t read the public community history for this report.'} {Boolean(report.classificationUnknown) && 'Some posts could not be reliably identified as support questions.'}</p>}
      {measured > 0 && (
        <>
          <div className="diagnostic-report-score">
            {report.grade && <div className="diagnostic-grade-mark"><span>Support grade</span><strong aria-label={`Response grade ${report.grade}`}>{report.grade}</strong><span>{BENCHMARK.find(([grade]) => grade === report.grade)?.[2]}</span></div>}
            <div className="diagnostic-grade-rate"><b>{percentage.format(report.within24h / measured)}</b><br />Received a first public reply within 24 hours</div>
          </div>
          <dl className="diagnostic-report-counts">
            <div><dt>Questions measured</dt><dd>{measured}</dd></div>
            <div><dt>Median first reply</dt><dd>{median == null ? 'Not available' : median < 60 ? `${Math.round(median)} min` : `${(median / 60).toFixed(1)} hrs`}</dd></div>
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
        {report.fixture ? 'Local test fixture · ' : ''}Date-based public sample · {report.threadsRead} threads read · {report.windowsRead} of {report.windowsRequested} date windows read · {report.eligible} eligible support questions.
        {Boolean(report.classificationUnknown) && <> Support intent could not be determined for {report.classificationUnknown} sampled posts.</>}
        {report.unknown > 0 && <> Reply timing was unavailable for {report.unknown} {report.unknown === 1 ? 'question' : 'questions'}. {report.unknown === 1 ? 'It was' : 'They were'} excluded from the grade.</>}
      </p>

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
