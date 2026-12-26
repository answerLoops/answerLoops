import { readFileSync, readdirSync } from 'node:fs'
import { getTableConfig, PgDialect } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { ticketReplies } from '@/lib/db/schema'

const migration = '0122_latest_customer_reply_index.sql'
const indexName = 'idx_ticket_replies_latest_customer'

describe('latest customer reply index', () => {
  it('has one migration at its sequence number and creates the targeted partial index', () => {
    const migrations = readdirSync('drizzle').filter((file) => /^0122_.*\.sql$/.test(file))
    expect(migrations).toEqual([migration])

    const statement = readFileSync(`drizzle/${migration}`, 'utf8')
      .replace(/^--.*$/gm, '')
      .replace(/\s+/g, ' ')
      .trim()
    expect(statement).toBe(
      `CREATE INDEX IF NOT EXISTS ${indexName} ON ticket_replies (ticket_id, id DESC) WHERE author_role = 'customer';`,
    )
  })

  it('keeps the schema index aligned with the migration key order and predicate', () => {
    const index = getTableConfig(ticketReplies).indexes.find(({ config }) => config.name === indexName)
    expect(index?.config.columns).toMatchObject([
      { name: 'ticket_id', indexConfig: { order: 'asc' } },
      { name: 'id', indexConfig: { order: 'desc' } },
    ])
    const predicate = index?.config.where
    expect(predicate && new PgDialect().sqlToQuery(predicate)).toEqual({
      sql: `"ticket_replies"."author_role" = 'customer'`,
      params: [],
    })
  })
})
