// Stand-in for the diagnostic service. It checks the same credential and
// speaks the same contract, with made-up example.org results: never real
// community data, and never an answer about a real product.
import { createServer } from 'node:http'

const asked = { question: 'Where can I find recordings of past sessions?', questionUrl: 'https://forum.example.org/t/2', publicReplies: 0, ageHours: 72 }
const quote = 'Recordings of past sessions are listed under Resources.'
const guide = { url: 'https://example.org/help/recordings', title: 'Session recordings', excerpt: `## Recordings\n${quote}`, quote, quotes: [quote] }
const reply = { ...guide, url: 'https://forum.example.org/t/2/3', title: 'Accepted reply in this thread', kind: 'community-reply' }
const base = { ...asked, answer: null, source: null, review: 'no-source', answers: [], sampled: 24, sampleLabel: 'forum topics', sourceUrl: 'https://forum.example.org', sourcePlatform: 'discourse', observedQuestions: [] }
const drafted = (sources, answer = 'Open **Resources** and choose the session you missed.') => ({ ...base, answer, source: sources[0], sources, review: 'checked' })

const results = {
  draft: { ...drafted([guide]), insights: { noReplyAfterDay: 4, noReplyEligible: 12 } },
  guide: { ...base, linkedGuide: { ...asked, publicReplies: 2, guide: { url: guide.url, title: guide.title }, accepted: true, threads: 3 } },
  reply: { ...drafted([reply]), publicReplies: 1, acceptedAnswer: true, guidesRead: 12 },
  blocked: { ...base, question: null, questionUrl: null, review: 'no-question', guidesRead: 0, guideDiscoveryIncomplete: true, observedQuestions: [{ text: `Title: ${asked.question} [RESOLVED]`, url: asked.questionUrl, publicReplies: 8, ageHours: 4200, acceptedAnswer: true }] },
  open: base,
  none: { ...base, question: null, questionUrl: null, review: 'no-question' },
  long: drafted([guide, reply], Array.from({ length: 14 }, (_, i) => `${i + 1}. Open Resources, choose session ${i + 1} and press Play.`).join('\n')),
  slow: drafted([guide]),
}

createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const json = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  if (req.headers.authorization !== `Bearer ${process.env.COMMUNITY_DIAGNOSTIC_SERVICE_TOKEN}`) return json(401, { error: 'Unauthorized' })
  const body = JSON.parse(raw || '{}')
  console.log('[diagnostic stand-in]', req.url, body.communityUrl ?? 'pasted question or follow-up')
  if (req.url === '/api/community-diagnostic-lead') return json(200, { ok: true })
  const name = body.communityUrl ? new URL(body.communityUrl).hostname.split('.')[0] : 'open'
  if (name === 'fail') return json(502, { error: 'upstream' })
  const result = body.question ? { ...base, question: body.question, questionUrl: null, sampled: 0 } : results[name] ?? results.open
  if (!req.headers.accept?.includes('application/x-ndjson')) return json(200, result)
  res.writeHead(200, { 'content-type': 'application/x-ndjson' })
  const send = event => res.write(JSON.stringify(event) + '\n')
  const wait = ms => new Promise(done => setTimeout(done, ms))
  const pause = name === 'slow' ? 4000 : 150
  send({ type: 'progress', progress: { stage: 'community', sampled: 24, sampleLabel: 'forum topics', questionsFound: 1, questions: [{ text: asked.question, url: asked.questionUrl }] } })
  await wait(pause)
  send({ type: 'progress', progress: { stage: 'guides', guidesRead: 1 } })
  await wait(pause)
  send({ type: 'result', result })
  res.end()
}).listen(Number(process.env.STUB_PORT), '127.0.0.1')
