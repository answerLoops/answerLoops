import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

// Regression for #221: in production the logger used to write directly to
// process.stdout. Next.js's production server only forwards what its request
// workers emit through the console API to the container's log stream, so
// request-time logger.info/warn/error calls never reached the log collector —
// only boot output (which runs on the main server process, where a direct
// stdout write does land) was visible. The logger must go through the console
// API in production, keeping its structured JSON one-line-per-entry shape and
// routing warn/error to stderr so severity-aware collectors keep working.

type Recorded = { stream: 'out' | 'err'; line: string }

function readEntries(recorded: Recorded[]): Array<Record<string, unknown>> {
  return recorded.map((r) => JSON.parse(r.line))
}

describe('logger production output (issue #221)', () => {
  let recorded: Recorded[]

  beforeEach(() => {
    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'production')
    recorded = []
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      recorded.push({ stream: 'out', line: String(args[0]) })
    })
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      recorded.push({ stream: 'err', line: String(args[0]) })
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('emits request-time info logs through console so the server forwards them', async () => {
    const { logger } = await import('@/lib/logger')

    logger.info('ticket created', { module: 'bot', ticketId: 7 })

    expect(recorded).toHaveLength(1)
    expect(recorded[0].stream).toBe('out')
    const entry = readEntries(recorded)[0]
    expect(entry).toMatchObject({ level: 'info', msg: 'ticket created', module: 'bot', ticketId: 7 })
    expect(typeof entry.ts).toBe('string')
    expect(recorded[0].line.endsWith('\n')).toBe(false) // console adds the newline
  })

  it('routes warnings to stderr as structured JSON', async () => {
    const { logger } = await import('@/lib/logger')

    logger.warn('stuck ticket sweep: retry failed', { module: 'bot', ticketId: 3 })

    expect(recorded).toHaveLength(1)
    expect(recorded[0].stream).toBe('err')
    expect(readEntries(recorded)[0]).toMatchObject({ level: 'warn', msg: 'stuck ticket sweep: retry failed' })
  })

  it('routes errors to stderr as structured JSON', async () => {
    const { logger } = await import('@/lib/logger')

    logger.error('failed to fetch ticket', { module: 'api', requestId: 'req_1' })

    expect(recorded).toHaveLength(1)
    expect(recorded[0].stream).toBe('err')
    expect(readEntries(recorded)[0]).toMatchObject({
      level: 'error',
      msg: 'failed to fetch ticket',
      requestId: 'req_1',
    })
  })

  it('emits each call as exactly one line of valid JSON (no interleaved multi-arg output)', async () => {
    const { logger } = await import('@/lib/logger')

    logger.info('one', { module: 'a' })
    logger.warn('two', { module: 'b' })
    logger.error('three')

    expect(recorded).toHaveLength(3)
    for (const r of recorded) {
      expect(() => JSON.parse(r.line)).not.toThrow()
      expect(r.line).not.toContain('\n')
    }
    expect(readEntries(recorded).map((e) => e.msg)).toEqual(['one', 'two', 'three'])
  })
})
