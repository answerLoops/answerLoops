import { describe, it, expect, vi, beforeEach } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'

// updateOauthAccessToken at the SQL level: the provider tests only check that
// gmail.ts / outlook.ts pass a rotated refresh token as the 4th argument. This
// checks what the query then writes, so a rotated token is actually stored
// (encrypted) and a missing one never overwrites the token we already have.

const h = vi.hoisted(() => ({
  queries: [] as { sql: string; params: unknown[] }[],
}))

const fakeDb = drizzle(async (sql: string, params: unknown[]) => {
  h.queries.push({ sql, params })
  return { rows: [] }
})

vi.mock('@/lib/db/drizzle', () => ({ getDb: () => fakeDb }))
vi.mock('@/lib/crypto/tokens', () => ({
  encryptToken: (value: string) => `enc(${value})`,
  decryptToken: (value: string) => value.replace(/^enc\((.*)\)$/, '$1'),
}))

const ORG_ID = 5
const EXPIRES_AT = '2026-12-03T12:00:00.000Z'

async function run(refreshToken?: string | null) {
  const { updateOauthAccessToken } = await import('@/lib/db/queries/email-oauth')
  await updateOauthAccessToken(ORG_ID, '<access-token>', EXPIRES_AT, refreshToken)
  expect(h.queries).toHaveLength(1)
  return h.queries[0]
}

// Pair each SET column with the parameter bound to it.
function setColumns(query: { sql: string; params: unknown[] }): Record<string, unknown> {
  const setClause = query.sql.slice(query.sql.indexOf(' set ') + 5, query.sql.indexOf(' where '))
  const out: Record<string, unknown> = {}
  for (const match of setClause.matchAll(/"(\w+)" = \$(\d+)/g)) {
    out[match[1]] = query.params[Number(match[2]) - 1]
  }
  return out
}

beforeEach(() => {
  h.queries.length = 0
})

describe('updateOauthAccessToken', () => {
  it('stores a rotated refresh token, encrypted, alongside the new access token', async () => {
    const query = await run('<rotated-refresh-token>')
    const cols = setColumns(query)

    expect(query.sql).toMatch(/^update "email_oauth_connections"/)
    expect(cols.access_token).toBe('enc(<access-token>)')
    expect(cols.access_token_expires_at).toBe(EXPIRES_AT)
    expect(cols.refresh_token).toBe('enc(<rotated-refresh-token>)')
    expect(cols).toHaveProperty('updated_at')
    expect(query.params).not.toContain('<rotated-refresh-token>')
  })

  it.each([
    ['null', null],
    ['undefined', undefined],
    ['an empty string', ''],
  ])('leaves the stored refresh token alone when the new one is %s', async (_label, refreshToken) => {
    const query = await run(refreshToken)
    const cols = setColumns(query)

    expect(query.sql).not.toContain('"refresh_token"')
    expect(cols.access_token).toBe('enc(<access-token>)')
    expect(cols.access_token_expires_at).toBe(EXPIRES_AT)
  })

  it('only updates the row for the given org', async () => {
    const query = await run('<rotated-refresh-token>')

    const where = query.sql.slice(query.sql.indexOf(' where '))
    expect(where).toMatch(/"email_oauth_connections"\."org_id" = \$(\d+)/)
    const paramIndex = Number(where.match(/= \$(\d+)/)![1])
    expect(query.params[paramIndex - 1]).toBe(ORG_ID)
  })
})
