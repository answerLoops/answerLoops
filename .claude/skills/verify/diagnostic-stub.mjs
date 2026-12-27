// Local UI fixtures for the guided preview. The live benchmark uses the private service.
import { createServer } from 'node:http'

const quote = 'Recordings of past sessions are listed under Resources.'

createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const json = (status, body) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }
  if (req.headers.authorization !== `Bearer ${process.env.COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN}`) return json(401, { error: 'Unauthorized' })
  if (req.url === '/api/community-diagnostic-lead') return json(200, { ok: true, confirmationSent: true })

  const { intent, communityUrl, platform, period } = JSON.parse(raw || '{}')
  if (intent !== 'report' || !['30d','60d','90d'].includes(period)) return json(400, { error: 'Invalid report request' })
  let community
  try { community = new URL(communityUrl) }
  catch { return json(400, { error: 'Enter a public community URL.' }) }
  const name = platform === 'github' ? community.pathname.split('/')[2] : community.hostname.split('.')[0]
  if (name === 'fail') return json(502, { error: 'upstream' })

  const question = 'Where can I find the session recordings?'
  const questionUrl = platform === 'github' ? new URL(community.pathname.replace(/\/issues\/?$/, '').replace(/\/$/, '') + '/issues/42', community).href : new URL('/t/42', community).href
  const date = new Date()
  const start = new Date(date)
  start.setUTCDate(start.getUTCDate() - Number(period.slice(0,-1)))
  const empty = ['blocked','open'].includes(name)
  const discoveryOnly = platform === 'other' && name !== 'graded'
  const responseReport = {
    fixture: true, period, sourceUrl: community.href, startAt: start.toISOString(), endAt: date.toISOString(),
    threadsRead: empty || discoveryOnly ? 0 : 20, windowsRead: empty || discoveryOnly ? 0 : 3, windowsRequested: 3,
    eligible: empty || discoveryOnly ? 0 : 20, within24h: empty || discoveryOnly ? 0 : 14, after24h: empty || discoveryOnly ? 0 : 4,
    noPublicReply: empty || discoveryOnly ? 0 : 2, unknown: 0, medianFirstReplyMinutes: empty || discoveryOnly ? null : 504, grade: empty || discoveryOnly ? null : 'C',
    examples: empty || discoveryOnly ? [] : [{
      title: question, url: questionUrl,
      postedAt: new Date(date.getTime() - 7 * 86_400_000).toISOString(),
      firstReplyAt: new Date(date.getTime() - 4 * 86_400_000).toISOString(),
      status: 'after-24h',
    }],
  }
  const result = {
    intent: 'report', responseReport, question: null, questionUrl: null,
    sampled: responseReport.threadsRead, sampleLabel: 'test threads',
    review: 'no-question', answer: null, source: null,
  }
  if (!req.headers.accept?.includes('application/x-ndjson')) return json(200, result)

  res.writeHead(200, { 'content-type': 'application/x-ndjson' })
  const send = event => res.write(JSON.stringify(event) + '\n')
  const wait = ms => new Promise(done => setTimeout(done, ms))
  send({ type: 'progress', progress: { stage: 'report', report: responseReport } })
  await wait(name === 'slow' ? 4500 : 700)
  await wait(150)
  send({ type: 'result', result })
  res.end()
}).listen(Number(process.env.STUB_PORT), '127.0.0.1')
