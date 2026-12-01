import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// Infra coverage for the bundled-database overlay the installer uses when no
// DATABASE_URL is given (docker-compose.ghcr.postgres.yml), and for keeping
// docker-compose.ghcr.yml as it was for installs that bring their own
// Postgres. No YAML parser is a dependency of this repo, so, like
// docker-compose-bot-healthcheck.test.ts, this slices each block by its
// indentation and asserts on that slice alone.

const ROOT = process.cwd()
const OVERLAY = 'docker-compose.ghcr.postgres.yml'
const BASE = 'docker-compose.ghcr.yml'

function read(file: string): string {
  const p = path.join(ROOT, file)
  expect(fs.existsSync(p), `${file} not found`).toBe(true)
  return fs.readFileSync(p, 'utf-8')
}

/** Lines that are not comments, so wording in comments cannot satisfy or break a check. */
function code(text: string): string {
  return text
    .split('\n')
    .filter((l) => !l.trim().startsWith('#'))
    .map((l) => l.replace(/\s+#.*$/, ''))
    .join('\n')
}

/** The block under a key at the given indentation, up to the next key at that indentation or less. */
function block(text: string, key: string, indent: number): string | undefined {
  const lines = text.split('\n')
  const prefix = ' '.repeat(indent)
  const start = lines.findIndex((l) => l.startsWith(prefix) && !l.startsWith(prefix + ' ') && l.trim() === `${key}:`)
  if (start === -1) return undefined
  let end = lines.length
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i]
    if (l.trim() === '') continue
    const lead = l.length - l.trimStart().length
    if (lead <= indent) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n')
}

function service(text: string, name: string): string {
  const services = block(text, 'services', 0)
  expect(services, 'services: block').toBeDefined()
  const s = block(services!, name, 2)
  expect(s, `service ${name}`).toBeDefined()
  return s!
}

describe(`${OVERLAY}: the bundled database`, () => {
  const overlay = code(read(OVERLAY))

  it('adds a postgres service on the pgvector image docker-compose.yml uses', () => {
    const pg = service(overlay, 'postgres')
    expect(pg).toMatch(/image:\s*pgvector\/pgvector:pg16/)
    expect(code(read('docker-compose.yml'))).toMatch(/image:\s*pgvector\/pgvector:pg16/)
  })

  it('takes its password from POSTGRES_PASSWORD and refuses to start without one', () => {
    const pg = service(overlay, 'postgres')
    expect(pg).toMatch(/POSTGRES_PASSWORD:\s*\$\{POSTGRES_PASSWORD:\?/)
    expect(pg).toMatch(/POSTGRES_USER:\s*community/)
    expect(pg).toMatch(/POSTGRES_DB:\s*community/)
    // No fixed password anywhere in the file.
    expect(overlay).not.toMatch(/^\s+POSTGRES_PASSWORD:\s*[^$\s]/m)
  })

  it('has a pg_isready healthcheck', () => {
    const hc = block(service(overlay, 'postgres'), 'healthcheck', 4)
    expect(hc).toBeDefined()
    expect(hc).toMatch(/pg_isready -U community -d community/)
  })

  it('keeps its data in a named volume declared at the top level', () => {
    expect(service(overlay, 'postgres')).toMatch(/-\s*pgdata:\/var\/lib\/postgresql\/data/)
    const volumes = block(overlay, 'volumes', 0)
    expect(volumes).toBeDefined()
    expect(volumes).toMatch(/^\s{2}pgdata:/m)
  })

  it('publishes no database port to the host (any port must be bound to 127.0.0.1)', () => {
    const pg = service(overlay, 'postgres')
    const ports = block(pg, 'ports', 4)
    if (ports) {
      for (const line of ports.split('\n').slice(1).filter((l) => l.trim())) {
        expect(line).toMatch(/127\.0\.0\.1:/)
      }
    }
    expect(overlay).not.toMatch(/0\.0\.0\.0/)
    expect(overlay).not.toMatch(/"?5432:5432"?/)
  })

  for (const name of ['app', 'bot']) {
    it(`${name} waits for postgres to be healthy and is pointed at it`, () => {
      const svc = service(overlay, name)
      const deps = block(svc, 'depends_on', 4)
      expect(deps).toBeDefined()
      const pgDep = block(deps!, 'postgres', 6)
      expect(pgDep).toMatch(/condition:\s*service_healthy/)
      expect(svc).toMatch(/DATABASE_URL=postgres:\/\/community:\$\{POSTGRES_PASSWORD:\?[^}]*\}@postgres:5432\/community/)
      expect(svc).toMatch(/DIRECT_DATABASE_URL=postgres:\/\/community:\$\{POSTGRES_PASSWORD:\?[^}]*\}@postgres:5432\/community/)
    })
  }

  it('does not redefine images, ports or commands of the base services', () => {
    for (const name of ['app', 'bot']) {
      const svc = service(overlay, name)
      expect(svc).not.toMatch(/^\s{4}(image|ports|command|build):/m)
    }
  })
})

describe(`${BASE}: unchanged for installs that bring their own Postgres`, () => {
  const base = code(read(BASE))

  it('pins the project name, so the overlay volume is always answerloops_pgdata', () => {
    expect(base).toMatch(/^name:\s*answerloops\s*$/m)
  })

  it('starts no database and declares no volumes', () => {
    const services = block(base, 'services', 0)!
    expect(block(services, 'postgres', 2)).toBeUndefined()
    expect(block(base, 'volumes', 0)).toBeUndefined()
  })

  it('leaves DATABASE_URL to .env and gives app no database dependency', () => {
    expect(base).not.toMatch(/DATABASE_URL/)
    const app = service(base, 'app')
    expect(app).not.toMatch(/depends_on:/)
    const bot = service(base, 'bot')
    expect(bot).toMatch(/depends_on:\s*\n\s*-\s*app\s*$/m)
    expect(bot).not.toMatch(/postgres/)
  })
})
