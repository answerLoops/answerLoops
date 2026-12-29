import fs from 'node:fs'
import path from 'node:path'
import { getTableName } from 'drizzle-orm'
import { getTableConfig, type PgDatabase } from 'drizzle-orm/pg-core'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { widgetUsageDaily } from '@/lib/db/schema'
import { WIDGET_USAGE_AREAS, WIDGET_USAGE_EVENTS } from '@/lib/widget/usage-events'

/**
 * The parts of the site chat usage totals that need no database: the migration
 * agreeing with the schema, the statement the counter sends, and the names and
 * guards the embed script and the route have to share.
 */

const h = vi.hoisted(() => ({
  db: null as unknown,
  rateLimitShared: vi.fn(),
}))

vi.mock('@/lib/db/drizzle', () => ({ getDb: () => h.db as PgDatabase<never> }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/logger', () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }))

const statements: { query: string; params: unknown[] }[] = []
h.db = drizzle(async (query, params) => {
  statements.push({ query, params })
  return { rows: [] }
})

const migration = fs
  .readFileSync(path.join(process.cwd(), 'drizzle/0126_widget_usage_daily.sql'), 'utf8')
  .replace(/^\s*--.*$/gm, '')

const table = getTableConfig(widgetUsageDaily)
const SITE = 'our-site'

beforeEach(() => {
  statements.length = 0
  h.rateLimitShared.mockReset()
  h.rateLimitShared.mockResolvedValue({ ok: true })
  vi.stubEnv('SITE_CHAT_WIDGET_ID', SITE)
  vi.stubEnv('ORIGIN_VERIFY_SECRET', '')
})

afterEach(() => vi.unstubAllEnvs())

async function post(body: unknown, headers: Record<string, string> = {}) {
  const { POST } = await import('@/app/api/widget/usage/route')
  return POST(
    new Request('https://app.test/api/widget/usage', { method: 'POST', headers, body: JSON.stringify(body) })
  )
}

describe('drizzle/0126 and the schema', () => {
  const definition = migration.match(
    new RegExp(`CREATE TABLE IF NOT EXISTS ${getTableName(widgetUsageDaily)} \\(([\\s\\S]*)\\);`)
  )![1]
  const lines = definition.split('\n').map((l) => l.trim().replace(/,$/, '')).filter(Boolean)

  it('declares the same columns, types and nullability', () => {
    const inMigration = lines
      .filter((l) => !l.startsWith('PRIMARY KEY'))
      .map((l) => {
        const [name, type] = l.split(/\s+/)
        return { name, type, notNull: l.includes('NOT NULL') }
      })
    const inSchema = table.columns.map((c) => ({ name: c.name, type: c.getSQLType(), notNull: c.notNull }))
    expect(inMigration).toEqual(inSchema)
  })

  it('has the same primary key, which the counter conflicts on', () => {
    const key = lines.find((l) => l.startsWith('PRIMARY KEY'))!.match(/\((.*)\)/)![1].split(/,\s*/)
    expect(key).toEqual(table.primaryKeys[0].columns.map((c) => c.name))
  })
})

describe('countWidgetUsage', () => {
  it('inserts one for the UTC day, or adds one to that row', async () => {
    const { countWidgetUsage } = await import('@/lib/db/queries/widget-usage')
    await countWidgetUsage('docs', 'opened')

    expect(statements).toHaveLength(1)
    const [{ query, params }] = statements
    expect(query).toContain(`(now() AT TIME ZONE 'UTC')::date`)
    expect(query).toContain('on conflict ("day","area","event") do update set "count" = "widget_usage_daily"."count" + 1')
    expect(params).toEqual(['docs', 'opened', 1])
  })
})

describe('POST /api/widget/usage with the real guards', () => {
  it('accepts every step and area the shared list names', async () => {
    // The embed script spells these out itself, so check its copies too.
    const script = fs.readFileSync(path.join(process.cwd(), 'public/widget.js'), 'utf8')
    for (const name of [...WIDGET_USAGE_EVENTS, ...WIDGET_USAGE_AREAS]) expect(script).toContain(`'${name}'`)

    for (const area of WIDGET_USAGE_AREAS) {
      for (const event of WIDGET_USAGE_EVENTS) {
        expect((await post({ widgetId: SITE, event, area })).status).toBe(204)
      }
    }
    expect(statements).toHaveLength(WIDGET_USAGE_AREAS.length * WIDGET_USAGE_EVENTS.length)
  })

  it('refuses a request that skipped the edge proxy, before counting it', async () => {
    vi.stubEnv('ORIGIN_VERIFY_SECRET', '<origin-verify-value>')
    const body = { widgetId: SITE, event: 'shown', area: 'website' }

    expect((await post(body)).status).toBe(403)
    expect(h.rateLimitShared).not.toHaveBeenCalled()
    expect(statements).toHaveLength(0)

    expect((await post(body, { 'x-origin-verify': '<origin-verify-value>' })).status).toBe(204)
    expect(statements).toHaveLength(1)
  })

  it('limits each address separately', async () => {
    vi.stubEnv('ORIGIN_VERIFY_SECRET', '<origin-verify-value>')
    const body = { widgetId: SITE, event: 'shown', area: 'website' }
    for (const ip of ['203.0.113.1', '203.0.113.2']) {
      await post(body, { 'x-origin-verify': '<origin-verify-value>', 'cf-connecting-ip': ip })
    }
    const keys = h.rateLimitShared.mock.calls.map(([key]) => key as string)
    expect(new Set(keys).size).toBe(2)
    expect(keys[0]).toContain('203.0.113.1')
  })
})
