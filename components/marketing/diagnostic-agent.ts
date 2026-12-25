import { EventType, HttpAgent } from '@ag-ui/client'
import type { DiagnosticEvent, DiagnosticInput, DiagnosticProgress, DiagnosticResult } from '@/lib/marketing/diagnostic/types'

export const DIAGNOSTIC_AGENT = 'community-diagnostic'
export type DiagnosticAgentState = { progress: DiagnosticProgress[]; result: DiagnosticResult | null; error?: string }
export const emptyDiagnosticState = (): DiagnosticAgentState => ({ progress: [], result: null })

/** Adapter for the AG-UI client. The existing public endpoint
 * remains the sole admission/validation boundary. No runtime/model request,
 * visitor conversation, or workspace data is added by the adapter. */
export function createDiagnosticAgent() {
  return new HttpAgent({
    url: '/api/community-diagnostic',
    agentId: DIAGNOSTIC_AGENT,
    initialState: emptyDiagnosticState(),
    fetch: async (url, request) => {
      const run = JSON.parse(String(request.body)) as { runId: string; threadId: string; forwardedProps?: { diagnosticInput?: DiagnosticInput } }
      const input = run.forwardedProps?.diagnosticInput
      if (!input) throw new Error('Enter a public community URL and choose an analysis period.')
      const abort = new AbortController()
      const responsePromise = fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
        body: JSON.stringify(input),
        signal: AbortSignal.any([request.signal ?? abort.signal, abort.signal, AbortSignal.timeout(30_000)]),
      })
      const encoder = new TextEncoder()
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
      let cancelled = false
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          const emit = (event: object) => { if (!cancelled) controller.enqueue(encoder.encode('data: ' + JSON.stringify(event) + '\n\n')) }
          const state = emptyDiagnosticState()
          const update = () => emit({ type: EventType.STATE_SNAPSHOT, snapshot: state })
          emit({ type: EventType.RUN_STARTED, runId: run.runId, threadId: run.threadId })
          try {
            const response = await responsePromise.catch((error:unknown) => {
              if(error instanceof TypeError) throw new Error('We couldn’t connect to the diagnostic. Your community URL and period are still here. Please try again.')
              throw error
            })
            if (!response.ok) {
              const data = await response.json().catch(() => null)
              throw new Error(typeof data?.error === 'string' ? data.error : 'The diagnostic is temporarily unavailable. Please try again.')
            }
            if (response.headers.get('content-type')?.includes('application/x-ndjson') && response.body) {
              reader = response.body.getReader()
              const decoder = new TextDecoder()
              let buffer = ''
              const receive = (line: string) => {
                if (!line.trim()) return
                const event = JSON.parse(line) as DiagnosticEvent
                if (event.type === 'progress') {
                  state.progress = [...state.progress.filter(p => p.stage !== event.progress.stage), event.progress]
                  update()
                } else if (event.type === 'result') state.result = event.result
                else if (event.type === 'error') throw new Error(event.error)
              }
              while (true) {
                const { done, value } = await reader.read()
                buffer += decoder.decode(value, { stream: !done })
                const lines = buffer.split('\n')
                buffer = lines.pop() ?? ''
                for (const line of lines) receive(line)
                if (done) { receive(buffer); break }
              }
            } else state.result = await response.json().catch(() => null)
            if (!state.result) throw new Error('The diagnostic was interrupted. Your community URL and period are still here. Please try again.')
          } catch (error) {
            state.result = null
            state.error = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
              ? 'This is taking longer than expected. Please try again.'
              : error instanceof Error ? error.message : 'The diagnostic is temporarily unavailable. Please try again.'
          } finally {
            await reader?.cancel().catch(() => {})
          }
          update()
          emit({ type: EventType.RUN_FINISHED, runId: run.runId, threadId: run.threadId })
          if (!cancelled) controller.close()
        },
        cancel() { cancelled = true; abort.abort(); return reader?.cancel().catch(() => {}) },
      })
      return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    },
  })
}
