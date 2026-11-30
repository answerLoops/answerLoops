import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'

// getDiscordGuildOrgId answers "which org is this server connected to?" for
// the slash endpoints. A server whose row is disabled is still connected to
// its org, so the lookup must not filter on `enabled`: treating a disabled row
// as "no row" would make the server look unconnected.

const h = vi.hoisted(() => ({
  calls: [] as { sql: string; params: unknown[] }[],
  rows: [] as unknown[][],
}))

const fakeDb = drizzle(async (sql: string, params: unknown[]) => {
  h.calls.push({ sql, params })
  return { rows: h.rows }
})

vi.mock('@/lib/db/drizzle', () => ({ getDb: () => fakeDb }))

import { getDiscordGuildOrgId } from '@/lib/db/queries/discord-guilds'

beforeEach(() => {
  h.calls.length = 0
  h.rows = []
})

describe('getDiscordGuildOrgId', () => {
  it('looks the server up by guild id only, whatever its enabled state', async () => {
    h.rows = [[42]]

    expect(await getDiscordGuildOrgId('200000000000000001')).toBe(42)

    expect(h.calls).toHaveLength(1)
    const { sql, params } = h.calls[0]
    expect(sql).toMatch(/from "discord_guilds"/)
    expect(sql).toMatch(/"guild_id" = \$1/)
    expect(sql).not.toMatch(/enabled/)
    expect(params[0]).toBe('200000000000000001')
    expect(params).toHaveLength(2) // guild id + limit
  })

  it('returns the org for a disabled server row', async () => {
    // The query result carries only org_id; a disabled row is returned like any other.
    h.rows = [[7]]
    expect(await getDiscordGuildOrgId('200000000000000002')).toBe(7)
  })

  it('returns null when the server has no row', async () => {
    h.rows = []
    expect(await getDiscordGuildOrgId('200000000000000003')).toBeNull()
  })
})
