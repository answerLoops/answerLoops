import { randomBytes, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { SQL } from 'drizzle-orm'
import { PgDialect } from 'drizzle-orm/pg-core'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DELETE, GET } from '@/app/api/signup-context/route'
import { SIGNUP_CONTEXT_COOKIE, SIGNUP_CONTEXT_MAX_AGE } from '@/lib/auth/signup-context'
import { getDb } from '@/lib/db/drizzle'
import { signupContextEvents } from '@/lib/db/schema'

vi.mock('@/lib/db/drizzle', () => ({ getDb: vi.fn() }))

const origin = 'https://app.example.test'
const key = randomBytes(32).toString('base64url')
const dialect = new PgDialect()

beforeEach(() => {
  vi.mocked(getDb).mockReset()
  vi.stubEnv('APP_URL', origin)
  vi.stubEnv('SIGNUP_CONTEXT_KEY', key)
})

afterEach(() => vi.unstubAllEnvs())

function request(query: string, { token, method = 'GET' }: { token?: string; method?: string } = {}) {
  return new NextRequest(`${origin}/api/signup-context${query}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  })
}

it('redirects signup to the canonical origin and sets a host-scoped cookie only for valid, enabled context', async () => {
  vi.stubEnv('NODE_ENV', 'production')
  const context = randomUUID()
  const valid = await GET(request(`?context=${context}`))
  expect(valid.status).toBe(307)
  expect(valid.headers.get('location')).toBe(`${origin}/login?new=1`)
  expect(valid.headers.get('cache-control')).toBe('private, no-store')
  expect(valid.headers.get('referrer-policy')).toBe('no-referrer')
  expect(valid.cookies.get(SIGNUP_CONTEXT_COOKIE)).toMatchObject({
    value: context, httpOnly: true, secure: true, sameSite: 'lax', path: '/', maxAge: SIGNUP_CONTEXT_MAX_AGE,
  })
  expect(valid.headers.get('set-cookie')).not.toMatch(/\bdomain=/i)

  const invalid = await GET(request('?context=invalid'))
  expect(invalid.headers.get('location')).toBe(`${origin}/login?new=1`)
  expect(invalid.headers.get('set-cookie')).toBeNull()

  vi.stubEnv('SIGNUP_CONTEXT_KEY', '')
  const disabled = await GET(request(`?context=${context}`))
  expect(disabled.headers.get('location')).toBe(`${origin}/login?new=1`)
  expect(disabled.headers.get('set-cookie')).toBeNull()
  expect(getDb).not.toHaveBeenCalled()
})

it('rejects unauthenticated event reads and acknowledgements before accessing the database', async () => {
  const eventId = randomUUID()
  const read = await GET(request('?workspace=42'))
  const ack = await DELETE(request(`?id=${eventId}`, { method: 'DELETE' }))

  expect(read.status).toBe(401)
  expect(ack.status).toBe(401)
  expect(getDb).not.toHaveBeenCalled()
})

it('reads the requested workspace in creation order and deletes only the acknowledged event', async () => {
  const event = {
    id: randomUUID(), workspaceId: 42, context: randomUUID(), emailDigest: '<email-digest>',
    createdAt: new Date().toISOString(),
  }
  const limit = vi.fn(async () => [event])
  const orderBy = vi.fn((_clause: SQL) => ({ limit }))
  const filter = vi.fn((_clause: SQL) => ({ orderBy }))
  const from = vi.fn(() => ({ where: filter }))
  const removeFilter = vi.fn(async (_clause: SQL) => undefined)
  const remove = vi.fn(() => ({ where: removeFilter }))
  vi.mocked(getDb).mockReturnValue({
    select: vi.fn(() => ({ from })), delete: remove,
  } as unknown as ReturnType<typeof getDb>)

  const read = await GET(request('?workspace=42&limit=3', { token: key }))
  expect(read.status).toBe(200)
  expect(await read.json()).toEqual({ events: [event] })
  expect(from).toHaveBeenCalledWith(signupContextEvents)
  expect(dialect.sqlToQuery(filter.mock.calls[0][0])).toMatchObject({
    sql: '"signup_context_events"."workspace_id" = $1', params: [42],
  })
  expect(dialect.sqlToQuery(orderBy.mock.calls[0][0]).sql).toBe('"signup_context_events"."created_at" asc')
  expect(limit).toHaveBeenCalledWith(3)
  expect(dialect.sqlToQuery(removeFilter.mock.calls[0][0]).sql).toBe('"signup_context_events"."created_at" < $1')

  const invalid = await DELETE(request('?id=invalid', { token: key, method: 'DELETE' }))
  expect(invalid.status).toBe(400)
  expect(remove).toHaveBeenCalledOnce()

  const ack = await DELETE(request(`?id=${event.id}`, { token: key, method: 'DELETE' }))
  expect(ack.status).toBe(204)
  expect(await ack.text()).toBe('')
  expect(remove).toHaveBeenLastCalledWith(signupContextEvents)
  expect(dialect.sqlToQuery(removeFilter.mock.calls[1][0])).toMatchObject({
    sql: '"signup_context_events"."id" = $1', params: [event.id],
  })
})

it('migrates an RLS-enabled event table with one event per workspace', () => {
  const migration = readFileSync('drizzle/0125_signup_context_events.sql', 'utf8')

  expect(migration).toMatch(/CREATE TABLE signup_context_events/u)
  expect(migration).toMatch(/workspace_id integer NOT NULL UNIQUE REFERENCES orgs\(id\) ON DELETE CASCADE/u)
  expect(migration).toMatch(/CREATE INDEX \w+ ON signup_context_events \(created_at\)/u)
  expect(migration).toMatch(/ALTER TABLE signup_context_events ENABLE ROW LEVEL SECURITY/u)
})
