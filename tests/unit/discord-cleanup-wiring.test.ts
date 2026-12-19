import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

// Structural checks for the Discord disconnect cleanup that the behavioral
// tests cannot reach without a live database or a Discord gateway: how the
// cleanup migration is picked up by the custom runner, how the bot answers a
// slash command used in a server it cannot serve, and that the end-to-end
// slash specs send a server id on every request.

const ROOT = process.cwd()
const read = (p: string) => fs.readFileSync(path.join(ROOT, p), 'utf-8')

describe('0095 cleanup migration and the custom runner (lib/db/migrate.ts)', () => {
  const FILE = '0095_discord_disconnect_cleanup.sql'
  const sqlFiles = fs.readdirSync(path.join(ROOT, 'drizzle')).filter((f) => f.endsWith('.sql')).sort()
  const text = read(`drizzle/${FILE}`)
  const code = text.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').trim()

  it('is the only migration with its number and runs after every earlier one', () => {
    expect(sqlFiles.filter((f) => f.startsWith('0095_'))).toEqual([FILE])
    const idx = sqlFiles.indexOf(FILE)
    expect(idx).toBeGreaterThan(sqlFiles.indexOf('0094_widget_window_size.sql'))
    expect(sqlFiles.indexOf('0094_widget_window_size.sql')).toBeGreaterThan(-1)
  })

  it('is executed by the runner as exactly one statement', () => {
    // The runner splits on statement-breakpoint markers and executes each piece.
    const pieces = text.split('--> statement-breakpoint').map((s) => s.trim()).filter(Boolean)
    expect(pieces).toHaveLength(1)
    // One SQL statement: a single terminating semicolon at the very end.
    expect(code.match(/;/g)).toHaveLength(1)
    expect(code.endsWith(';')).toBe(true)
  })

  it('only deletes rows and changes no schema', () => {
    expect(code).toMatch(/^DELETE FROM discord_guilds\b/)
    expect(code).not.toMatch(/\b(DROP|ALTER|CREATE|TRUNCATE|UPDATE|INSERT)\b/i)
    // Only discord_guilds rows are deleted; integrations is read in the subquery only.
    expect(code.match(/DELETE FROM/gi)).toHaveLength(1)
  })
})

describe('bot/index.ts InteractionCreate for a server the bot cannot serve', () => {
  const src = read('bot/index.ts')
  const start = src.indexOf('client.on(Events.InteractionCreate')
  const end = src.indexOf('\n  })', start)
  const handler = src.slice(start, end)

  it('finds the handler', () => {
    expect(start).toBeGreaterThan(-1)
    expect(handler).toContain('resolveSlashConfig(')
  })

  it('replies privately with the not-connected message and returns before running either command', () => {
    const guard = handler.match(/if \(!slashCfg\) \{([\s\S]*?)\n    \}/)
    expect(guard, 'expected an `if (!slashCfg) { ... }` guard').not.toBeNull()
    const body = guard![1]
    expect(body).toMatch(/cmd\.reply\(\{[^}]*content:\s*SLASH_NOT_CONNECTED_MESSAGE[^}]*\}\)/)
    expect(body).toMatch(/cmd\.reply\(\{[^}]*flags:\s*MessageFlags\.Ephemeral[^}]*\}\)/)
    expect(body).toMatch(/\breturn\b/)
    expect(body).not.toMatch(/handleAsk|handleSummarize/)

    const guardAt = handler.indexOf('if (!slashCfg)')
    expect(guardAt).toBeLessThan(handler.indexOf('handleAsk('))
    expect(guardAt).toBeLessThan(handler.indexOf('handleSummarize('))
  })

  it('passes the per-server config, not the shared fallback, to both commands', () => {
    expect(handler).toMatch(/handleAsk\(cmd, slashCfg\)/)
    expect(handler).toMatch(/handleSummarize\(cmd, slashCfg\)/)
  })

  it('imports the ephemeral flag and the shared message', () => {
    expect(src).toMatch(/\bMessageFlags\b[\s\S]*?from 'discord\.js'/)
    expect(src).toMatch(/SLASH_NOT_CONNECTED_MESSAGE[\s\S]*?from '\.\/slash'/)
  })
})

describe('e2e/slash.spec.ts sends a server id on every request', () => {
  const src = read('e2e/slash.spec.ts')
  // Each `request.post('/api/slash/...', { ... })` call, up to its closing `})`.
  const calls = [...src.matchAll(/request\.post\('\/api\/slash\/[^']+',\s*\{([\s\S]*?)\n    \}\)/g)].map((m) => m[1])

  it('finds every slash request in the spec', () => {
    const total = (src.match(/request\.post\('\/api\/slash\//g) ?? []).length
    expect(total).toBeGreaterThan(0)
    expect(calls).toHaveLength(total)
  })

  it('includes guild_id in each request body', () => {
    for (const body of calls) expect(body).toMatch(/guild_id:\s*E2E_GUILD_ID/)
  })

  it('uses a numeric server id the endpoints accept', () => {
    const id = src.match(/const E2E_GUILD_ID = '([^']+)'/)?.[1]
    expect(id).toMatch(/^\d{17,20}$/)
  })
})
