import { readBodyCapped } from '@/lib/http/read-body-capped'
import { resolveReportForumAccess } from './forum-access'
import type { DiagnosticReportPlatform, DiagnosticResult } from './types'

const COVERAGE_TIMEOUT_MS = 2_500
const MAX_EVENT_LENGTH = 128 * 1024

async function annotateReport(result: DiagnosticResult, platform: DiagnosticReportPlatform, signal: AbortSignal) {
  const report = result?.responseReport
  if (!report) return result
  const budget = AbortSignal.any([signal, AbortSignal.timeout(COVERAGE_TIMEOUT_MS)])
  if (budget.aborted) return result
  // DNS resolution can outlive an abort. Preserve the report when the optional
  // coverage lookup runs over budget, even if the network operation lingers.
  return new Promise<DiagnosticResult>(resolve => {
    const done = () => resolve(result)
    budget.addEventListener('abort', done, { once: true })
    void resolveReportForumAccess(report, platform, budget).then(forumAccess => {
      resolve(forumAccess ? { ...result, responseReport: { ...report, forumAccess } } : result)
    }, done).finally(() => budget.removeEventListener('abort', done))
  })
}

export function annotateReportStream(body: ReadableStream<Uint8Array>, platform: DiagnosticReportPlatform, signal: AbortSignal) {
  const decoder = new TextDecoder()
  const encoder = new TextEncoder()
  let pending = ''
  let passthrough = false
  async function annotateLine(line: string) {
    if (line.length > MAX_EVENT_LENGTH) return line
    try {
      const event = JSON.parse(line)
      if (event?.type !== 'result') return line
      const result = await annotateReport(event.result, platform, signal)
      return result === event.result ? line : JSON.stringify({ ...event, result })
    } catch { return line }
  }
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    async transform(chunk, controller) {
      const decoded = decoder.decode(chunk, { stream: true })
      if (passthrough) { controller.enqueue(encoder.encode(decoded)); return }
      const lines = (pending + decoded).split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) controller.enqueue(encoder.encode(await annotateLine(line) + '\n'))
      if (pending.length > MAX_EVENT_LENGTH) {
        controller.enqueue(encoder.encode(pending))
        passthrough = true
        pending = ''
      }
    },
    async flush(controller) {
      const rest = pending + decoder.decode()
      if (rest) controller.enqueue(encoder.encode(passthrough ? rest : await annotateLine(rest)))
    },
  }))
}

export async function annotateReportJson(upstream: Response, platform: DiagnosticReportPlatform, signal: AbortSignal) {
  const raw = await readBodyCapped(upstream, MAX_EVENT_LENGTH)
  if (raw === null) throw new Error('Report response exceeds the public response limit')
  try {
    const original = JSON.parse(raw)
    const result = await annotateReport(original, platform, signal)
    return result === original ? raw : JSON.stringify(result)
  } catch { return raw }
}
