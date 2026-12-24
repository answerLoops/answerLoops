import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

// Covers the self-host installer (`npx @answerloops/agent-sdk setup`) choosing
// between a database of your own (DATABASE_URL set) and a bundled Postgres
// (DATABASE_URL not set), recording that choice in .env, and starting compose
// with the matching files. External commands (git, docker, the health poll)
// are mocked; .env handling runs for real against a temp directory.

const runMock = vi.fn(async (_cmd: string, _args: string[], _opts?: unknown) => 0)
const waitForHealthMock = vi.fn(async (_url: string, _timeout?: number, _logs?: string) => {})
let repoDirForSetup = ''

vi.mock('../../packages/agent-sdk/src/cli/util.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../packages/agent-sdk/src/cli/util.js')>()
  return { ...actual, run: (cmd: string, args: string[], opts?: unknown) => runMock(cmd, args, opts) }
})
vi.mock('../../packages/agent-sdk/src/cli/prereqs.js', () => ({ checkPrereqs: async () => {} }))
vi.mock('../../packages/agent-sdk/src/cli/repo.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../packages/agent-sdk/src/cli/repo.js')>()),
  ensureRepo: async () => repoDirForSetup,
}))
vi.mock('../../packages/agent-sdk/src/cli/health.js', () => ({
  waitForHealth: (url: string, timeout?: number, logs?: string) => waitForHealthMock(url, timeout, logs),
}))
vi.mock('../../packages/agent-sdk/src/cli/skills.js', () => ({ installSkills: async () => {} }))

const { ensureEnv, bundledDatabaseUrl } = await import('../../packages/agent-sdk/src/cli/env.js')
const { runSetup } = await import('../../packages/agent-sdk/src/cli/setup.js')

class ExitCalled extends Error {
  constructor(public code: number | undefined) {
    super(`process.exit(${code})`)
  }
}

// Keys the installer can write; none of them may ever show up twice in .env.
const MANAGED_KEYS = [
  'AUTH_SECRET',
  'ENCRYPTION_KEY',
  'POSTGRES_PASSWORD',
  'DATABASE_URL',
  'ANSWERLOOPS_BUNDLED_DB',
  'AUTH_URL',
  'AUTH_GOOGLE_ID',
  'AUTH_GOOGLE_SECRET',
]

// Placeholder values only: angle-bracket descriptors, nothing that looks like a key.
const USER_VALUES = [
  'AUTH_URL=http://localhost:3999',
  'AUTH_GOOGLE_ID=<your-google-oauth-client-id>',
  'AUTH_GOOGLE_SECRET=<your-google-oauth-client-secret>',
]
const OWN_DATABASE_URL = 'postgresql://<user>:<password>@<your-db-host>:5432/<database>'

let repoDir: string
let output: string[]

function readEnv(): Record<string, string> {
  const out: Record<string, string> = {}
  for (const line of fs.readFileSync(path.join(repoDir, '.env'), 'utf8').split('\n')) {
    const eq = line.indexOf('=')
    if (eq > 0 && !line.trim().startsWith('#')) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim()
  }
  return out
}

function keyCount(key: string): number {
  return fs
    .readFileSync(path.join(repoDir, '.env'), 'utf8')
    .split('\n')
    .filter((l) => l.trim().startsWith(`${key}=`)).length
}

function writeEnv(lines: string[]): void {
  fs.writeFileSync(path.join(repoDir, '.env'), lines.join('\n') + '\n')
}

function addOverlay(): void {
  fs.writeFileSync(path.join(repoDir, 'docker-compose.ghcr.postgres.yml'), 'services: {}\n')
}

function expectExit(fn: () => unknown): void {
  expect(fn).toThrow(ExitCalled)
}

beforeEach(() => {
  repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'answerloops-cli-'))
  repoDirForSetup = repoDir
  output = []
  for (const key of [...MANAGED_KEYS, 'AUTH_GITHUB_ID', 'AUTH_GITHUB_SECRET', 'DIRECT_DATABASE_URL', 'COMPOSE_PROJECT_NAME']) {
    vi.stubEnv(key, undefined)
  }
  const capture = (...args: unknown[]) => {
    output.push(args.map(String).join(' '))
  }
  vi.spyOn(console, 'log').mockImplementation(capture)
  vi.spyOn(console, 'error').mockImplementation(capture)
  vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
    throw new ExitCalled(code)
  }) as never)
  runMock.mockClear()
  waitForHealthMock.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(repoDir, { recursive: true, force: true })
})

describe('ensureEnv: a database of your own (DATABASE_URL set)', () => {
  it('uses DATABASE_URL from .env and bundles nothing', () => {
    addOverlay()
    writeEnv([`DATABASE_URL=${OWN_DATABASE_URL}`, ...USER_VALUES])

    const { dbMode } = ensureEnv(repoDir)

    expect(dbMode).toBe('external')
    const env = readEnv()
    expect(env.DATABASE_URL).toBe(OWN_DATABASE_URL)
    expect(env.POSTGRES_PASSWORD).toBeUndefined()
    expect(env.ANSWERLOOPS_BUNDLED_DB).toBeUndefined()
    expect(output).toContain('✓ using the database in DATABASE_URL')
    expect(output.join('\n')).not.toMatch(/bundled Postgres/)
  })

  it('uses a DATABASE_URL exported in the environment, and saves it to .env so the containers receive it', () => {
    addOverlay()
    writeEnv(USER_VALUES)
    vi.stubEnv('DATABASE_URL', OWN_DATABASE_URL)

    const { dbMode } = ensureEnv(repoDir)

    expect(dbMode).toBe('external')
    expect(readEnv().DATABASE_URL).toBe(OWN_DATABASE_URL)
    expect(readEnv().POSTGRES_PASSWORD).toBeUndefined()
    expect(keyCount('DATABASE_URL')).toBe(1)
  })
})

describe('ensureEnv: bundled Postgres (DATABASE_URL not set)', () => {
  it('generates POSTGRES_PASSWORD, points DATABASE_URL at the bundled service and records the choice', () => {
    addOverlay()
    writeEnv(USER_VALUES)

    const { dbMode } = ensureEnv(repoDir)

    expect(dbMode).toBe('bundled')
    const env = readEnv()
    expect(env.POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{64}$/)
    expect(env.DATABASE_URL).toBe(`postgres://community:${env.POSTGRES_PASSWORD}@postgres:5432/community`)
    expect(env.DATABASE_URL).toBe(bundledDatabaseUrl(env.POSTGRES_PASSWORD))
    expect(env.ANSWERLOOPS_BUNDLED_DB).toBe('true')
    expect(output).toContain('✓ using a bundled Postgres database (data in the answerloops_pgdata volume)')
  })

  it('names the volume after COMPOSE_PROJECT_NAME when one is set, as compose does', () => {
    addOverlay()
    writeEnv([...USER_VALUES, 'COMPOSE_PROJECT_NAME=my-support'])

    ensureEnv(repoDir)

    expect(output).toContain('✓ using a bundled Postgres database (data in the my-support_pgdata volume)')
  })

  it('reuses the same password on a re-run and never duplicates a .env line', () => {
    addOverlay()
    writeEnv(USER_VALUES)

    ensureEnv(repoDir)
    const first = readEnv()
    output = []
    const second = ensureEnv(repoDir)

    expect(second.dbMode).toBe('bundled')
    expect(readEnv()).toEqual(first)
    for (const key of MANAGED_KEYS) expect(keyCount(key), key).toBe(1)
    expect(output.join('\n')).not.toMatch(/generated/)
  })

  it('keeps the password from a run that stopped on missing values, and reuses it once they are added', () => {
    addOverlay()
    writeEnv([])

    expectExit(() => ensureEnv(repoDir))
    expect(output.join('\n')).toMatch(/AUTH_URL — /)
    expect(output.join('\n')).not.toMatch(/DATABASE_URL — /)
    const password = readEnv().POSTGRES_PASSWORD
    expect(password).toMatch(/^[0-9a-f]{64}$/)

    fs.appendFileSync(path.join(repoDir, '.env'), USER_VALUES.join('\n') + '\n')
    expect(ensureEnv(repoDir).dbMode).toBe('bundled')
    expect(readEnv().POSTGRES_PASSWORD).toBe(password)
    for (const key of MANAGED_KEYS) expect(keyCount(key), key).toBe(1)
  })

  it('fills the empty DATABASE_URL= line of a copied .env.example in place instead of adding a second one', () => {
    addOverlay()
    writeEnv(['# Required', 'DATABASE_URL=', 'AUTH_SECRET=', 'ENCRYPTION_KEY=', ...USER_VALUES])

    ensureEnv(repoDir)

    const lines = fs.readFileSync(path.join(repoDir, '.env'), 'utf8').split('\n')
    expect(lines[1]).toMatch(/^DATABASE_URL=postgres:\/\/community:[0-9a-f]{64}@postgres:5432\/community$/)
    for (const key of MANAGED_KEYS) expect(keyCount(key), key).toBe(1)
  })

  it('stays bundled on later runs even though DATABASE_URL is now set, and warns when it was edited', () => {
    addOverlay()
    writeEnv(USER_VALUES)
    ensureEnv(repoDir)

    const envPath = path.join(repoDir, '.env')
    const edited = fs
      .readFileSync(envPath, 'utf8')
      .replace(/^DATABASE_URL=.*$/m, `DATABASE_URL=${OWN_DATABASE_URL}`)
    fs.writeFileSync(envPath, edited)
    output = []

    expect(ensureEnv(repoDir).dbMode).toBe('bundled')
    expect(output.join('\n')).toMatch(/DATABASE_URL in .* is not used/)
    expect(readEnv().DATABASE_URL).toBe(OWN_DATABASE_URL)
  })

  it('refuses to make up a new password for an install whose database already exists', () => {
    addOverlay()
    writeEnv([...USER_VALUES, 'ANSWERLOOPS_BUNDLED_DB=true', 'DATABASE_URL=postgres://community:<old>@postgres:5432/community'])

    expectExit(() => ensureEnv(repoDir))

    expect(output.join('\n')).toMatch(/POSTGRES_PASSWORD is missing/)
    expect(readEnv().POSTGRES_PASSWORD).toBeUndefined()
  })

  it('stops before writing anything when the checkout has no bundled-database overlay', () => {
    writeEnv(USER_VALUES)
    const before = fs.readFileSync(path.join(repoDir, '.env'), 'utf8')

    expectExit(() => ensureEnv(repoDir))

    expect(output.join('\n')).toMatch(/docker-compose\.ghcr\.postgres\.yml is missing/)
    expect(fs.readFileSync(path.join(repoDir, '.env'), 'utf8')).toBe(before)
  })
})

describe('ensureEnv: GitHub sign-in with the bundled database', () => {
  const GITHUB_VALUES = [
    'AUTH_URL=http://localhost:3999',
    'AUTH_GITHUB_ID=<your-github-oauth-client-id>',
    'AUTH_GITHUB_SECRET=<your-github-oauth-client-secret>',
  ]

  it('accepts a GitHub pair without Google and still bundles the database', () => {
    addOverlay()
    writeEnv(GITHUB_VALUES)

    const { dbMode } = ensureEnv(repoDir)

    expect(dbMode).toBe('bundled')
    expect(readEnv().ANSWERLOOPS_BUNDLED_DB).toBe('true')
    expect(output.join('\n')).not.toMatch(/Missing required configuration/)
  })

  it('saves a GitHub pair exported in the environment to .env so the containers receive it', () => {
    addOverlay()
    writeEnv(['AUTH_URL=http://localhost:3999', 'AUTH_GITHUB_ID=', 'AUTH_GITHUB_SECRET='])
    vi.stubEnv('AUTH_GITHUB_ID', '<your-github-oauth-client-id>')
    vi.stubEnv('AUTH_GITHUB_SECRET', '<your-github-oauth-client-secret>')

    ensureEnv(repoDir)

    const env = readEnv()
    expect(env.AUTH_GITHUB_ID).toBe('<your-github-oauth-client-id>')
    expect(env.AUTH_GITHUB_SECRET).toBe('<your-github-oauth-client-secret>')
    expect(keyCount('AUTH_GITHUB_ID')).toBe(1)
    expect(keyCount('AUTH_GITHUB_SECRET')).toBe(1)
  })

  it('lists both provider pairs when neither is complete, after writing the generated values', () => {
    addOverlay()
    writeEnv(['AUTH_URL=http://localhost:3999', 'AUTH_GITHUB_ID=<your-github-oauth-client-id>'])

    expectExit(() => ensureEnv(repoDir))

    const text = output.join('\n')
    expect(text).toMatch(/At least one complete OAuth provider pair is required/)
    expect(text).toMatch(/AUTH_GOOGLE_ID/)
    expect(text).toMatch(/AUTH_GITHUB_SECRET/)
    expect(text).not.toMatch(/ {4}AUTH_GITHUB_ID/)
    expect(readEnv().POSTGRES_PASSWORD).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe('ensureEnv: --external-db', () => {
  it('fails with the missing DATABASE_URL guidance instead of bundling', () => {
    addOverlay()
    writeEnv(USER_VALUES)

    expectExit(() => ensureEnv(repoDir, { externalDb: true }))

    const text = output.join('\n')
    expect(text).toMatch(/Missing required configuration/)
    expect(text).toMatch(/DATABASE_URL — a Postgres connection string you run and control/)
    expect(text).toMatch(/without --external-db/)
    const env = readEnv()
    expect(env.POSTGRES_PASSWORD).toBeUndefined()
    expect(env.ANSWERLOOPS_BUNDLED_DB).toBeUndefined()
    expect(env.DATABASE_URL).toBeUndefined()
  })

  it('uses DATABASE_URL normally when it is set', () => {
    addOverlay()
    writeEnv([`DATABASE_URL=${OWN_DATABASE_URL}`, ...USER_VALUES])
    expect(ensureEnv(repoDir, { externalDb: true }).dbMode).toBe('external')
  })

  it('refuses on an install that already runs the bundled database', () => {
    addOverlay()
    writeEnv(USER_VALUES)
    ensureEnv(repoDir)
    output = []

    expectExit(() => ensureEnv(repoDir, { externalDb: true }))
    expect(output.join('\n')).toMatch(/This install uses the bundled database/)
  })
})

describe('ensureEnv: secrets are never printed', () => {
  it('logs no generated or user-supplied secret in bundled or external mode', () => {
    addOverlay()
    writeEnv(USER_VALUES)
    ensureEnv(repoDir)
    ensureEnv(repoDir)
    const env = readEnv()

    const text = output.join('\n')
    for (const key of ['AUTH_SECRET', 'ENCRYPTION_KEY', 'POSTGRES_PASSWORD', 'DATABASE_URL', 'AUTH_GOOGLE_SECRET']) {
      expect(env[key], key).toBeTruthy()
      expect(text).not.toContain(env[key])
    }
    expect(text).toMatch(/✓ generated POSTGRES_PASSWORD/)
  })
})

describe('runSetup: compose files match the database mode', () => {
  it('external database: starts only docker-compose.ghcr.yml', async () => {
    addOverlay()
    writeEnv([`DATABASE_URL=${OWN_DATABASE_URL}`, ...USER_VALUES])

    await runSetup({ targetDir: repoDir, withSkills: false })

    expect(runMock).toHaveBeenCalledTimes(1)
    expect(runMock.mock.calls[0][0]).toBe('docker')
    expect(runMock.mock.calls[0][1]).toEqual(['compose', '-f', 'docker-compose.ghcr.yml', 'up', '-d'])
    expect(waitForHealthMock).toHaveBeenCalledWith(
      'http://localhost:3999/api/health',
      undefined,
      'docker compose -f docker-compose.ghcr.yml logs app -f',
    )
  })

  it('bundled database: adds the postgres overlay, on the first run and every re-run', async () => {
    addOverlay()
    writeEnv(USER_VALUES)
    const expected = [
      'compose',
      '-f',
      'docker-compose.ghcr.yml',
      '-f',
      'docker-compose.ghcr.postgres.yml',
      'up',
      '-d',
    ]

    await runSetup({ targetDir: repoDir, withSkills: false })
    await runSetup({ targetDir: repoDir, withSkills: false })

    expect(runMock).toHaveBeenCalledTimes(2)
    expect(runMock.mock.calls[0][1]).toEqual(expected)
    expect(runMock.mock.calls[1][1]).toEqual(expected)
    expect(waitForHealthMock.mock.calls[0][2]).toBe(
      'docker compose -f docker-compose.ghcr.yml -f docker-compose.ghcr.postgres.yml logs app -f',
    )
    expect(output.join('\n')).toContain(
      'docker compose -f docker-compose.ghcr.yml -f docker-compose.ghcr.postgres.yml <command>',
    )
  })

  it('--external-db without DATABASE_URL stops before starting anything', async () => {
    addOverlay()
    writeEnv(USER_VALUES)

    await expect(runSetup({ targetDir: repoDir, withSkills: false, externalDb: true })).rejects.toThrow(ExitCalled)
    expect(runMock).not.toHaveBeenCalled()
  })
})

describe('CLI entry point exposes --external-db', () => {
  it('parses the flag and documents it in the help text', () => {
    const src = fs.readFileSync(path.join(process.cwd(), 'packages/agent-sdk/src/cli/index.ts'), 'utf8')
    expect(src).toMatch(/"external-db":\s*\{\s*type:\s*"boolean"/)
    expect(src).toMatch(/externalDb:\s*values\["external-db"\]/)
    expect(src).toMatch(/--external-db\s+Never bundle Postgres/)
  })
})
