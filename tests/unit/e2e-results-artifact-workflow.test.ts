import { describe, expect, it } from 'vitest'
import { readFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * Guards the "Upload e2e results" step in the test-e2e CI job. It keeps the
 * Playwright traces from a failed run so a flaky failure can be read after the
 * fact. Nothing goes red if the step is deleted, moved before the test run, or
 * switched to run on every build, so this pins each of those.
 */
const PINNED_UPLOAD_ARTIFACT = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9'

async function job(): Promise<string> {
  const ci = await readFile(path.join(process.cwd(), '.github/workflows/ci.yml'), 'utf8')
  const start = ci.indexOf('\n  test-e2e:')
  expect(start, 'test-e2e job is missing from ci.yml').toBeGreaterThan(-1)
  // Slice to the next job at the same indent, or EOF when it is the last one.
  const rest = ci.slice(start + 1)
  const next = rest.search(/\n {2}[a-z][a-z0-9-]*:\n/)
  return next === -1 ? rest : rest.slice(0, next)
}

/** The job's steps, each as its own block of text, in order. */
async function steps(): Promise<string[]> {
  const block = await job()
  const stepsAt = block.indexOf('\n    steps:\n')
  expect(stepsAt, 'test-e2e has no steps').toBeGreaterThan(-1)
  return block
    .slice(stepsAt + '\n    steps:\n'.length)
    .split(/\n(?= {6}- )/)
    .map((s) => s.replace(/^\n+/, ''))
    .filter((s) => s.startsWith('      - '))
}

/** Value of a `key: value` line in a step, with any trailing comment removed. */
function field(step: string, key: string): string | undefined {
  const m = step.match(new RegExp(`^\\s*(?:- )?${key}:\\s*(.+?)\\s*$`, 'm'))
  return m?.[1].replace(/\s+#.*$/, '').replace(/^['"]|['"]$/g, '')
}

describe('test-e2e CI job — e2e results artifact', () => {
  async function uploadStep() {
    const all = await steps()
    const index = all.findIndex((s) => field(s, 'name') === 'Upload e2e results')
    expect(index, 'Upload e2e results step is missing from test-e2e').toBeGreaterThan(-1)
    return { all, index, step: all[index] }
  }

  it('has exactly one upload step, placed after the pnpm test:e2e run', async () => {
    const { all, index } = await uploadStep()

    expect(all.filter((s) => field(s, 'name') === 'Upload e2e results')).toHaveLength(1)
    const run = all.findIndex((s) => field(s, 'run') === 'pnpm test:e2e')
    expect(run, 'pnpm test:e2e step is missing from test-e2e').toBeGreaterThan(-1)
    expect(index).toBeGreaterThan(run)
  })

  it('runs only when an earlier step failed', async () => {
    const { step } = await uploadStep()

    expect(field(step, 'if')).toBe('failure()')
  })

  it('uses upload-artifact pinned to a full commit SHA', async () => {
    const { step } = await uploadStep()

    const uses = field(step, 'uses')
    expect(uses).toBe(PINNED_UPLOAD_ARTIFACT)
    expect(uses).toMatch(/@[0-9a-f]{40}$/)
    expect(step).toMatch(/# v7\.0\.2/)
  })

  it('uploads the Playwright test-results directory with a finite retention', async () => {
    const { step } = await uploadStep()

    expect(field(step, 'path')).toBe('test-results/')
    const retention = Number(field(step, 'retention-days'))
    expect(Number.isInteger(retention)).toBe(true)
    expect(retention).toBeGreaterThan(0)
    expect(retention).toBeLessThanOrEqual(7)
    expect(field(step, 'if-no-files-found')).toBe('ignore')
  })
})
