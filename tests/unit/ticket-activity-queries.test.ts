// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { drizzle } from 'drizzle-orm/pg-proxy'
import { getTableColumns } from 'drizzle-orm'
import { tickets } from '@/lib/db/schema'

// Locks the SQL shape of the activity queries. Compiled with drizzle's
// pg-proxy driver, so the statements are the real ones with no database.

type Call = { sql: string; params: unknown[] }

async function withDb(rows: (c: Call) => unknown[][] = () => []) {
  const calls: Call[] = []
  const fakeDb = drizzle(async (sqlText: string, params: unknown[]) => {
    const call = { sql: sqlText, params }
    calls.push(call)
    return { rows: rows(call) }
  })
  vi.spyOn(fakeDb, 'transaction').mockImplementation((callback) => callback(fakeDb as never))
  vi.doMock('@/lib/db/drizzle', () => ({ getDb: () => fakeDb }))
  vi.resetModules()
  return {
    calls,
    tq: await import('@/lib/db/queries/tickets'),
    nq: await import('@/lib/db/queries/notifications'),
  }
}

const ticketRow = () => [
  Object.keys(getTableColumns(tickets)).map((key) => {
    if (key === 'id') return 1
    if (key === 'orgId') return 3
    if (key === 'status') return 'open'
    if (key === 'lastActivityAt') return '2026-10-01T00:00:00.000Z'
    return null
  }),
]

const lower = (s: string) => s.toLowerCase()
const UNSEEN = /"last_customer_reply_at" is not null and \("tickets"\."last_seen_at" is null or "tickets"\."last_customer_reply_at" > "tickets"\."last_seen_at"\)/

describe('markTicketSeen', () => {
  it('updates the ticket scoped by id and org, then clears its unread notifications', async () => {
    const { calls, tq } = await withDb((c) => (lower(c.sql).startsWith('update "tickets"') ? [[7]] : []))
    expect(await tq.markTicketSeen(7, 3)).toBe(true)
    expect(calls).toHaveLength(2)

    const t = lower(calls[0].sql)
    expect(t).toMatch(/^update "tickets" set "last_seen_at" = greatest\(clock_timestamp\(\), "tickets"\."last_customer_reply_at"\) where \("tickets"\."id" = \$1 and "tickets"\."org_id" = \$2\) returning "id"/)
    expect(calls[0].params).toEqual([7, 3])

    const n = lower(calls[1].sql)
    expect(n).toMatch(/^update "notifications" set "read" = \$1 where/)
    expect(n).toContain('"notifications"."ticket_id" = $2')
    expect(n).toContain('"notifications"."org_id" = $3')
    expect(n).toContain('"notifications"."read" = $4')
    expect(calls[1].params).toEqual([1, 7, 3, 0])
  })

  it('returns false and touches no notifications when the ticket is not in that org', async () => {
    const { calls, tq } = await withDb()
    expect(await tq.markTicketSeen(7, 99)).toBe(false)
    expect(calls).toHaveLength(1)
    expect(calls.some((c) => lower(c.sql).includes('"notifications"'))).toBe(false)
  })
})

describe('returnTicketToNewReplies', () => {
  it('only returns workspace tickets with replies and preserves their original reply time', async () => {
    const { calls, tq } = await withDb((c) => lower(c.sql).startsWith('update "tickets"') ? [[7]] : [])
    expect(await tq.returnTicketToNewReplies(17, 3)).toBe(true)
    const update = calls.find((c) => lower(c.sql).startsWith('update "tickets"'))!
    expect(update.params).toEqual([null, 3, 17])
    expect(update.sql).toContain('"last_customer_reply_at" is not null')
    expect(update.sql).toContain('pg_current_xact_id()::text')
    expect(update.sql.split(' where ')[0]).not.toContain('last_customer_reply_at')
    expect(calls).toHaveLength(2)
  })
})

describe('unseen activity queries', () => {
  it('getUnseenActivityTickets filters by org and unseen condition, returning preview, total, channels, and snapshot', async () => {
    const mockChannels = [{ platform: 'github', count: 12 }, { platform: 'discord', count: 5 }]
    const { calls, tq } = await withDb(() => [[...ticketRow()[0], '2026-10-02T00:00:00.123456Z|10:11:', 17, mockChannels, { author: 'Latest replier', content: 'A new reply' }]])
    const out = await tq.getUnseenActivityTickets(3, 5)
    expect(out.tickets).toHaveLength(1)
    expect(out.tickets[0].latest_customer_reply).toEqual({ author: 'Latest replier', content: 'A new reply' })
    expect(out.total).toBe(17)
    expect(out.channels).toEqual(mockChannels)
    expect(out.snapshot).toBe('2026-10-02T00:00:00.123456Z|10:11:')
    expect(calls).toHaveLength(1)
    const q = lower(calls[0].sql)
    expect(q).toContain('"tickets"."org_id" = $2')
    expect(q).toContain('"tickets"."org_id" = $1')
    expect(q).toMatch(UNSEEN)
    expect(q).toContain('pg_current_snapshot()')
    expect(q).toContain('count(*) over ()')
    expect(q).toContain("r.author_role = 'customer'")
    expect(q).toContain('order by r.id desc')
    expect(q).toContain('json_agg')
    expect(q).toMatch(/order by "tickets"."last_customer_reply_at" desc, "tickets"."id" desc limit \$3/)
    expect(calls[0].params).toEqual([3, 3, 5])
  })

  it('getUnseenActivityTickets defaults to a limit of 8', async () => {
    const { calls, tq } = await withDb()
    await tq.getUnseenActivityTickets(3)
    expect(calls[0].params).toEqual([3, 3, 8])
  })

})

describe('getTickets activity options', () => {
  it('default ordering is by created_at and ignores last_activity_at', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets({}, 3)
    const q = lower(calls[0].sql)
    expect(q).toMatch(/order by "tickets"\."created_at" desc, "tickets"\."id" desc/)
    expect(q.slice(q.indexOf(' where '))).not.toContain('last_customer_reply_at')
    expect(q.slice(q.indexOf(' where '))).not.toContain('last_activity_at')
  })

  it('newActivity adds the unseen condition', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets({ newActivity: true }, 3)
    expect(lower(calls[0].sql)).toMatch(UNSEEN)
  })

  it('sort activity orders by last_activity_at desc then id desc', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets({ sort: 'activity' }, 3)
    expect(lower(calls[0].sql)).toMatch(/order by "tickets"\."last_activity_at" desc, "tickets"\."id" desc/)
  })

  it('sort activity applies the cursor on last_activity_at, not created_at', async () => {
    const { calls, tq } = await withDb()
    const at = '2026-10-02T03:04:05.678Z'
    await tq.getTickets({ sort: 'activity' }, 3, 20, { createdAt: at, id: 9 })
    const q = lower(calls[0].sql)
    expect(q).toMatch(/\("tickets"\."last_activity_at" < \$\d+ or \("tickets"\."last_activity_at" = \$\d+ and "tickets"\."id" < \$\d+\)\)/)
    expect(q).not.toMatch(/"tickets"\."created_at" </)
    expect(calls[0].params.filter((p) => typeof p === 'string' && p.startsWith('2026-10-02'))).toHaveLength(2)
    expect(calls[0].params).toContain(9)
  })

  it('ignores invalid calendar dates in the customer reply cursor', async () => {
    const { calls, tq } = await withDb()
    const at = '2026-02-30T03:04:05.123456Z'
    await tq.getTickets({ newActivity: true, sort: 'activity' }, 3, 20, { createdAt: at, id: 9 })
    expect(lower(calls[0].sql)).toMatch(UNSEEN)
    expect(calls[0].params).not.toContain(at)
  })

  it('the created sort keeps the cursor on created_at', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets({}, 3, 20, { createdAt: '2026-10-02T00:00:00.000Z', id: 9 })
    const q = lower(calls[0].sql)
    expect(q).toMatch(/"tickets"\."created_at" < \$\d+/)
    expect(q).not.toMatch(/"tickets"\."last_activity_at" </)
  })

  it('sort oldest orders by created_at asc then id asc and uses ascending cursor comparisons', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets({ sort: 'oldest' }, 3, 5, { createdAt: '2026-10-02T00:00:00.000Z', id: 9 })
    const q = lower(calls[0].sql)
    expect(q).toMatch(/\("tickets"\."created_at" > \$\d+ or \("tickets"\."created_at" = \$\d+ and "tickets"\."id" > \$\d+\)\)/)
    expect(q).toMatch(/order by "tickets"\."created_at" asc, "tickets"\."id" asc limit \$\d+/)
  })

  it('platform filter adds source_platform condition for valid platforms', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets({ platform: 'github' }, 3)
    const q = lower(calls[0].sql)
    expect(q).toContain('"tickets"."org_id" = $1')
    expect(q).toContain('"tickets"."source_platform" = $2')
    expect(calls[0].params).toEqual([3, 'github'])
  })

  it('platform filter safely ignores unknown channel values', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets({ platform: 'unknown_channel' as never }, 3)
    const q = lower(calls[0].sql)
    expect(q).toContain('"tickets"."org_id" = $1')
    expect(q).not.toContain('"tickets"."source_platform"')
    expect(calls[0].params).toEqual([3])
  })

  it('combines platform with status, priority, category, newActivity, and pagination cursor', async () => {
    const { calls, tq } = await withDb()
    await tq.getTickets(
      {
        status: 'open',
        priority: 'high',
        category: 'bug',
        platform: 'discord',
        newActivity: true,
        sort: 'activity',
      },
      3,
      50,
      { createdAt: '2026-10-02T00:00:00.000Z', id: 12 }
    )
    const q = lower(calls[0].sql)
    expect(q).toContain('"tickets"."org_id" = $1')
    expect(q).toContain('"tickets"."status" = $2')
    expect(q).toContain('"tickets"."priority" = $3')
    expect(q).toContain('"tickets"."category" = $4')
    expect(q).toContain('"tickets"."source_platform" = $5')
    expect(q).toMatch(UNSEEN)
    expect(q).toMatch(/order by "tickets"\."last_customer_reply_at" desc, "tickets"\."id" desc limit \$\d+/)
    expect(q).toMatch(/"tickets"\."last_customer_reply_at" < \$\d+::timestamptz/)
    expect(calls[0].params).toContain('2026-10-02T00:00:00.000Z')
    expect(calls[0].params).toContain('discord')
  })
})

describe('recordCustomerReply activity columns', () => {
  async function run(status: string) {
    const { calls, tq } = await withDb((c) => {
      const q = lower(c.sql)
      if (q.startsWith('select')) return [ticketRow()[0].map((v, i) => (Object.keys(getTableColumns(tickets))[i] === 'status' ? status : v))]
      if (q.startsWith('insert into "ticket_replies"')) return [[11]]
      return []
    })
    await tq.recordCustomerReply(1, 'hi', { authorName: 'alice', messageId: 'm-1' })
    return calls.filter((c) => lower(c.sql).startsWith('update "tickets"'))
  }

  it.each(['open', 'resolved'])('sets both activity columns in a single UPDATE (%s ticket)', async (status) => {
    const updates = await run(status)
    expect(updates).toHaveLength(1)
    const q = lower(updates[0].sql)
    expect(q).toContain('"last_activity_at" = $')
    expect(q).toContain('"last_customer_reply_at" = greatest(')
    expect(q).toContain('"tickets"."last_seen_at" + interval')
  })
})

describe('notifications queries', () => {
  it('hands the bell ISO timestamps even though Postgres stores "2026-10-29 21:02:03+00"', async () => {
    // select order: id, org_id, ticket_id, type, message, read, created_at, then the joined ticket number
    const { nq } = await withDb(() => [[9, 3, 4, 'ticket_activity', 'alice replied on #7', 0, '2026-10-29 21:02:03+00', 7]])
    const [row] = await nq.getRecentNotifications(3)
    expect(row.created_at).toBe('2026-10-29T21:02:03.000Z')
    expect(row.ticket_number).toBe(7)
  })

  it('getRecentNotifications left-joins tickets on id and org, scopes to the org, newest first, with a limit', async () => {
    const { calls, nq } = await withDb()
    await nq.getRecentNotifications(3, 15)
    const q = lower(calls[0].sql)
    expect(q).toMatch(/left join "tickets" on \("tickets"\."id" = "notifications"\."ticket_id" and "tickets"\."org_id" = "notifications"\."org_id"\)/)
    expect(q).toMatch(/where "notifications"\."org_id" = \$1/)
    expect(q).toMatch(/order by "notifications"\."id" desc limit \$2/)
    expect(calls[0].params).toEqual([3, 15])
  })

  it('getRecentNotifications defaults to 20', async () => {
    const { calls, nq } = await withDb()
    await nq.getRecentNotifications(3)
    expect(calls[0].params).toEqual([3, 20])
  })

  it('markAllNotificationsRead updates only unread rows in the org and returns the count', async () => {
    const { calls, nq } = await withDb(() => [[1], [2], [3]])
    expect(await nq.markAllNotificationsRead(3)).toBe(3)
    const q = lower(calls[0].sql)
    expect(q).toMatch(/^update "notifications" set "read" = \$1 where \("notifications"\."org_id" = \$2 and "notifications"\."read" = \$3\)/)
    expect(calls[0].params).toEqual([1, 3, 0])
  })
})
