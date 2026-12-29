import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getTableColumns, getTableName } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { widgetUsageDaily } from '@/lib/db/schema'

/** widget_usage_daily (drizzle/0126) against a real PostgreSQL. */

const migrationSql = fs.readFileSync(path.resolve('drizzle/0126_widget_usage_daily.sql'), 'utf8')
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `widget_usage_${randomUUID().replaceAll('-', '')}`

describe.skipIf(!url)('widget usage totals', () => {
  let sql: ReturnType<typeof postgres>

  beforeAll(async () => {
    sql = postgres(url!, { max: 1, onnotice: () => {} })
    await sql.unsafe(`CREATE SCHEMA ${schema}`)
    await sql.unsafe(`SET search_path TO ${schema}`)
    await sql.unsafe(migrationSql)
    await sql.unsafe(migrationSql)
  })

  afterAll(async () => {
    await sql.unsafe(`DROP SCHEMA ${schema} CASCADE`)
    await sql.end()
  })

  it('has the columns the schema declares', async () => {
    const rows = await sql<{ column_name: string }[]>`
      SELECT column_name FROM information_schema.columns
      WHERE table_schema = ${schema} AND table_name = ${getTableName(widgetUsageDaily)}`
    expect(rows.map((r) => r.column_name).sort()).toEqual(
      Object.values(getTableColumns(widgetUsageDaily)).map((c) => c.name).sort()
    )
  })

  it('adds to one row per day, area and step', async () => {
    for (let i = 0; i < 3; i++) {
      await sql`INSERT INTO widget_usage_daily (day, area, event, count) VALUES ('2026-01-01', 'docs', 'opened', 1)
        ON CONFLICT (day, area, event) DO UPDATE SET count = widget_usage_daily.count + 1`
    }
    expect(await sql`SELECT count FROM widget_usage_daily`).toEqual([{ count: 3 }])
  })
})
