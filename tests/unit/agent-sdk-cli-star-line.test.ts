import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GITHUB_URL } from '@/lib/site'

// `answerloops setup` (packages/agent-sdk/src/cli/setup.ts) ends a successful
// self-host setup with one friendly line linking the repository. Only on
// success, only once, after the "live at" line, and with no tracking link.
// On an interactive terminal the link text is a clickable OSC 8 hyperlink;
// the full URL is always printed as plain text too.

const m = vi.hoisted(() => ({
  log: vi.fn(),
  run: vi.fn(async () => 0),
  fail: vi.fn((msg: string) => {
    throw new Error(msg)
  }),
  waitForHealth: vi.fn(async () => {}),
}))

vi.mock('../../packages/agent-sdk/src/cli/util.js', () => ({ log: m.log, run: m.run, fail: m.fail }))
vi.mock('../../packages/agent-sdk/src/cli/prereqs.js', () => ({ checkPrereqs: vi.fn(async () => {}) }))
vi.mock('../../packages/agent-sdk/src/cli/repo.js', async (orig) => ({
  ...(await orig<typeof import('../../packages/agent-sdk/src/cli/repo')>()),
  ensureRepo: vi.fn(async () => '/tmp/does-not-exist-answerloops'),
}))
vi.mock('../../packages/agent-sdk/src/cli/env.js', () => ({ ensureEnv: vi.fn(() => ({ dbMode: 'external' as const })) }))
vi.mock('../../packages/agent-sdk/src/cli/health.js', () => ({ waitForHealth: m.waitForHealth }))
vi.mock('../../packages/agent-sdk/src/cli/skills.js', () => ({ installSkills: vi.fn(async () => {}) }))

const setup = () => import('../../packages/agent-sdk/src/cli/setup')

beforeEach(() => {
  vi.clearAllMocks()
  m.run.mockResolvedValue(0)
  m.waitForHealth.mockResolvedValue(undefined)
})

const ESC = '\u001b'
const OSC8_OPEN = `${ESC}]8;;${GITHUB_URL}${ESC}\\`
const OSC8_CLOSE = `${ESC}]8;;${ESC}\\`

describe('answerloops setup: the star line', () => {
  it('links the same repository the app uses, directly (no tracking redirect)', async () => {
    const { REPO_WEB_URL } = await import('../../packages/agent-sdk/src/cli/repo')
    expect(REPO_WEB_URL).toBe(GITHUB_URL)
    const { starLine } = await setup()
    for (const hyperlink of [true, false]) expect(starLine(hyperlink)).not.toMatch(/\/go\//)
  })

  it('on a terminal, wraps the link text in an OSC 8 hyperlink and still prints the full URL as text', async () => {
    const { starLine } = await setup()
    const line = starLine(true)
    expect(line).toBe(
      `⭐ If answerLoops is useful to you, a star helps other teams find it: ${OSC8_OPEN}Star answerLoops on GitHub${OSC8_CLOSE} (${GITHUB_URL})`
    )
    // The visible text, with the escapes stripped, is the same as the plain line.
    expect(line.replace(OSC8_OPEN, '').replace(OSC8_CLOSE, '')).toBe(starLine(false))
  })

  it('elsewhere, prints plain text with no escape characters at all', async () => {
    const { starLine } = await setup()
    const line = starLine(false)
    expect(line).toBe(`⭐ If answerLoops is useful to you, a star helps other teams find it: Star answerLoops on GitHub (${GITHUB_URL})`)
    expect(line).not.toContain(ESC)
    const controls = [...line].filter((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f)
    expect(controls).toEqual([])
  })

  it.each([
    [true, {}, true],
    [false, {}, false],
    [undefined, {}, false],
    [true, { CI: 'true' }, false],
    [true, { CI: '1' }, false],
    [true, { NO_COLOR: '1' }, false],
    [true, { TERM: 'dumb' }, false],
    [true, { CI: '', NO_COLOR: '', TERM: 'xterm-256color' }, true],
  ] as const)('hyperlinksSupported(isTTY=%s, env=%j) is %s', async (isTTY, env, expected) => {
    const { hyperlinksSupported } = await setup()
    expect(hyperlinksSupported(isTTY, env as NodeJS.ProcessEnv)).toBe(expected)
  })

  it('prints it once, right after the "live at" line, on success', async () => {
    const { runSetup } = await setup()
    await runSetup({ targetDir: '/tmp/x', withSkills: false })
    const lines = m.log.mock.calls.map((c) => c[0] as string)
    const live = lines.findIndex((l) => l.includes('Your instance is live at'))
    expect(live).toBeGreaterThan(-1)
    expect(lines[live + 1]).toContain('Star answerLoops on GitHub')
    expect(lines[live + 1]).toContain(`(${GITHUB_URL})`)
    expect(lines.filter((l) => l.includes('⭐'))).toHaveLength(1)
  })

  it('prints plain text when stdout is not a terminal (as under the test runner)', async () => {
    const { runSetup, starLine } = await setup()
    const original = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true })
    try {
      await runSetup({ targetDir: '/tmp/x', withSkills: false })
    } finally {
      Object.defineProperty(process.stdout, 'isTTY', { value: original, configurable: true })
    }
    const star = m.log.mock.calls.map((c) => c[0] as string).find((l) => l.includes('⭐'))
    expect(star).toBe(starLine(false))
  })

  it('prints the hyperlink on an interactive terminal outside CI', async () => {
    const { runSetup, starLine } = await setup()
    const original = process.stdout.isTTY
    Object.defineProperty(process.stdout, 'isTTY', { value: true, configurable: true })
    vi.stubEnv('CI', '')
    vi.stubEnv('NO_COLOR', '')
    vi.stubEnv('TERM', 'xterm-256color')
    try {
      await runSetup({ targetDir: '/tmp/x', withSkills: false })
    } finally {
      Object.defineProperty(process.stdout, 'isTTY', { value: original, configurable: true })
      vi.unstubAllEnvs()
    }
    const star = m.log.mock.calls.map((c) => c[0] as string).find((l) => l.includes('⭐'))
    expect(star).toBe(starLine(true))
  })

  it('does not print it when setup fails', async () => {
    m.run.mockResolvedValue(1)
    const { runSetup } = await setup()
    await expect(runSetup({ targetDir: '/tmp/x', withSkills: false })).rejects.toThrow(/docker compose up failed/)
    expect(m.log.mock.calls.some((c) => String(c[0]).includes('⭐'))).toBe(false)
  })

  it('does not print it when the instance never becomes healthy', async () => {
    m.waitForHealth.mockRejectedValue(new Error('timed out'))
    const { runSetup } = await setup()
    await expect(runSetup({ targetDir: '/tmp/x', withSkills: false })).rejects.toThrow('timed out')
    expect(m.log.mock.calls.some((c) => String(c[0]).includes('⭐'))).toBe(false)
  })
})
