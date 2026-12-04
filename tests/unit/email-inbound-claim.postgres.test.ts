import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getTableColumns } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emailMessages } from '@/lib/db/schema'

/**
 * Inbound email claims, threading and the automated reply count, against a
 * real PostgreSQL. A webhook delivery claims a message before working on it;
 * a retry of a delivery that failed part way must be able to take it over,
 * while a retry of a finished message must not create a second ticket.
 */

const h = vi.hoisted(() => ({ getDb: vi.fn() }))
vi.mock('@/lib/db/drizzle', () => ({ getDb: h.getDb }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const migrationName = '0101_email_message_processing.sql'
const migrationSql = fs.readFileSync(path.resolve('drizzle', migrationName), 'utf8')
const url = process.env.TEST_ACTIVITY_DATABASE_URL
const schema = `email_claim_${randomUUID().replaceAll('-', '')}`

describe('email message processing migration', () => {
  it('is selected by the PostgreSQL CI job', () => {
    expect(import.meta.url).toMatch(/\.postgres\.test\.ts$/)
    expect(fs.readFileSync('.github/workflows/ci.yml', 'utf8')).toContain('tests/unit/*.postgres.test.ts')
  })

  it('is the only 0101 migration and adds both columns the schema declares', () => {
    const migrations = fs.readdirSync(path.resolve('drizzle')).filter((f) => f.startsWith('0101_'))
    expect(migrations).toEqual([migrationName])
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS claimed_at TEXT')
    expect(migrationSql).toContain('ADD COLUMN IF NOT EXISTS automated BOOLEAN NOT NULL DEFAULT FALSE')
    const columns = Object.values(getTableColumns(emailMessages)).map((c) => c.name)
    expect(columns).toEqual(expect.arrayContaining(['claimed_at', 'automated']))
  })
})

describe.skipIf(!url)('inbound email claims on PostgreSQL', () => {
  let admin: postgres.Sql
  let client: postgres.Sql
  const q = () => import('@/lib/db/queries/email-messages')

  beforeAll(async () => {
    admin = postgres(url!, { max: 1, onnotice: () => {} })
    await admin`CREATE SCHEMA ${admin(schema)}`
    client = postgres(url!, {
      prepare: false,
      onnotice: () => {},
      connection: { search_path: `${schema},public,pg_catalog`, statement_timeout: 8_000 },
    })
    h.getDb.mockReturnValue(drizzle(client))
    // The table as 0014 created it and 0048 re-keyed it per workspace, then the
    // migration under test on top, so the test runs against the real shape.
    await client.unsafe(`
      CREATE TABLE email_messages (
        id SERIAL PRIMARY KEY,
        org_id INTEGER NOT NULL,
        direction TEXT NOT NULL,
        rfc_message_id TEXT NOT NULL,
        provider_message_id TEXT UNIQUE,
        in_reply_to TEXT,
        "references" TEXT,
        ticket_id INTEGER,
        from_addr TEXT,
        to_addr TEXT,
        subject TEXT,
        spam_verdict TEXT,
        status TEXT NOT NULL DEFAULT 'received',
        raw_payload JSONB,
        created_at TEXT NOT NULL DEFAULT (now())::text
      );
      CREATE UNIQUE INDEX email_messages_org_rfc_message_unique ON email_messages (org_id, rfc_message_id);
    `)
    for (const statement of migrationSql.split('--> statement-breakpoint').filter((part) => part.trim())) {
      await client.unsafe(statement)
    }
    // Running it a second time changes nothing.
    await client.unsafe(migrationSql)
  })

  afterAll(async () => {
    await admin`DROP SCHEMA IF EXISTS ${admin(schema)} CASCADE`
    await client?.end()
    await admin?.end()
  })

  beforeEach(async () => {
    await client`TRUNCATE email_messages RESTART IDENTITY`
  })

  const message = (rfcMessageId = '<m1@customer.example>', orgId = 1) => ({
    orgId,
    rfcMessageId,
    fromAddr: 'jane@customer.example',
    toAddr: 'support@acme.example',
    subject: 'Export fails',
  })

  const at = (iso: string) => new Date(iso)

  describe('claimInboundEmail', () => {
    it('claims a message the first time it arrives', async () => {
      const { claimInboundEmail } = await q()
      const row = await claimInboundEmail(message(), at('2026-12-03T10:00:00.000Z'))
      expect(row).toMatchObject({ status: 'received', claimed_at: '2026-12-03T10:00:00.000Z', direction: 'in' })
    })

    it('does not hand a message to a second delivery while the first is still working on it', async () => {
      const { claimInboundEmail } = await q()
      expect(await claimInboundEmail(message(), at('2026-12-03T10:00:00.000Z'))).not.toBeNull()
      expect(await claimInboundEmail(message(), at('2026-12-03T10:04:59.000Z'))).toBeNull()
    })

    it('lets a retry take over a message whose delivery released it after a failure', async () => {
      const { claimInboundEmail, releaseInboundEmail } = await q()
      const first = await claimInboundEmail(message(), at('2026-12-03T10:00:00.000Z'))
      await releaseInboundEmail(first!.id)
      const retry = await claimInboundEmail(message(), at('2026-12-03T10:00:30.000Z'))
      expect(retry).toMatchObject({ id: first!.id, claimed_at: '2026-12-03T10:00:30.000Z' })
      const [{ count }] = await client`SELECT count(*)::int AS count FROM email_messages`
      expect(count).toBe(1)
    })

    it('lets a retry take over a message whose delivery stopped without releasing it', async () => {
      const { claimInboundEmail, INBOUND_CLAIM_TTL_MS } = await q()
      const first = await claimInboundEmail(message(), at('2026-12-03T10:00:00.000Z'))
      const later = new Date(at('2026-12-03T10:00:00.000Z').getTime() + INBOUND_CLAIM_TTL_MS + 1000)
      expect(await claimInboundEmail(message(), later)).toMatchObject({ id: first!.id })
    })

    it('picks up a message an earlier failure left received with no claim (rows from before the migration)', async () => {
      const { claimInboundEmail } = await q()
      await client`INSERT INTO email_messages (org_id, direction, rfc_message_id, status) VALUES (1, 'in', '<m1@customer.example>', 'received')`
      expect(await claimInboundEmail(message(), at('2026-12-03T10:00:00.000Z'))).not.toBeNull()
    })

    it('never hands back a message that finished, whatever its outcome', async () => {
      const { claimInboundEmail, updateEmailMessageStatus, releaseInboundEmail } = await q()
      for (const [i, status] of (['processed', 'rejected_spam', 'rejected_loop', 'rejected_filter'] as const).entries()) {
        const id = `<done-${i}@customer.example>`
        const row = await claimInboundEmail(message(id), at('2026-12-03T10:00:00.000Z'))
        await updateEmailMessageStatus(row!.id, status)
        // Releasing a finished message leaves it alone.
        await releaseInboundEmail(row!.id)
        expect(await claimInboundEmail(message(id), at('2026-12-04T10:00:00.000Z')), status).toBeNull()
      }
    })

    it('never takes over an outgoing message that shares the Message-ID', async () => {
      const { claimInboundEmail, recordOutboundEmail } = await q()
      await recordOutboundEmail({ orgId: 1, rfcMessageId: '<m1@customer.example>', toAddr: 'jane@customer.example' })
      await client`UPDATE email_messages SET status = 'received'`
      expect(await claimInboundEmail(message(), at('2026-12-03T10:00:00.000Z'))).toBeNull()
    })

    it('keeps each workspace’s copy of the same email separate', async () => {
      const { claimInboundEmail } = await q()
      expect(await claimInboundEmail(message('<m1@customer.example>', 1), at('2026-12-03T10:00:00.000Z'))).not.toBeNull()
      expect(await claimInboundEmail(message('<m1@customer.example>', 2), at('2026-12-03T10:00:00.000Z'))).not.toBeNull()
    })
  })

  describe('findTicketByMessageIds', () => {
    it('finds the ticket even when a newer message in the thread has none', async () => {
      const { findTicketByMessageIds } = await q()
      await client`INSERT INTO email_messages (org_id, direction, rfc_message_id, ticket_id, status, created_at)
        VALUES (1, 'out', '<answer@acme.example>', 42, 'sent', '2026-12-03 10:00:00+00'),
               (1, 'in', '<rejected@customer.example>', NULL, 'rejected_filter', '2026-12-03 11:00:00+00')`
      expect(await findTicketByMessageIds(['<answer@acme.example>', '<rejected@customer.example>'], 1)).toBe(42)
    })

    it('returns null when no message in the thread has a ticket', async () => {
      const { findTicketByMessageIds } = await q()
      await client`INSERT INTO email_messages (org_id, direction, rfc_message_id, status) VALUES (1, 'in', '<x@customer.example>', 'received')`
      expect(await findTicketByMessageIds(['<x@customer.example>'], 1)).toBeNull()
    })
  })

  describe('countRecentAutomatedRepliesTo', () => {
    it('counts the sender’s tickets that got an automated reply within the window', async () => {
      const { countRecentAutomatedRepliesTo, recordOutboundEmail } = await q()
      const send = (id: string, ticketId: number, automated: boolean, toAddr = 'jane@customer.example') =>
        recordOutboundEmail({ orgId: 1, rfcMessageId: id, ticketId, toAddr, automated })
      await send('<a1@acme.example>', 10, true)
      await send('<a2@acme.example>', 11, true)
      await send('<s1@acme.example>', 12, false)
      await send('<a3@acme.example>', 13, true, 'someone-else@customer.example')
      const sinceIso = new Date(Date.now() - 60 * 60 * 1000).toISOString()
      expect(await countRecentAutomatedRepliesTo(1, 'jane@customer.example', sinceIso)).toBe(2)
      expect(await countRecentAutomatedRepliesTo(2, 'jane@customer.example', sinceIso)).toBe(0)
    })

    it('counts an answer and its rating prompt on one ticket once', async () => {
      const { countRecentAutomatedRepliesTo, recordOutboundEmail } = await q()
      for (const id of ['<ack@acme.example>', '<answer@acme.example>', '<rating@acme.example>']) {
        await recordOutboundEmail({ orgId: 1, rfcMessageId: id, ticketId: 10, toAddr: 'jane@customer.example', automated: true })
      }
      const sinceIso = new Date(Date.now() - 60 * 60 * 1000).toISOString()
      expect(await countRecentAutomatedRepliesTo(1, 'jane@customer.example', sinceIso)).toBe(1)
    })

    it('reads the database’s own created_at format, so replies sent earlier the same day count', async () => {
      const { countRecentAutomatedRepliesTo } = await q()
      // now()::text, as the column default writes it: "YYYY-MM-DD HH:MM:SS+00".
      await client`INSERT INTO email_messages (org_id, direction, rfc_message_id, to_addr, status, automated, created_at)
        VALUES (1, 'out', '<a@acme.example>', 'jane@customer.example', 'sent', true, '2026-12-03 10:30:00+00'),
               (1, 'out', '<b@acme.example>', 'jane@customer.example', 'sent', true, '2026-12-03 08:59:59+00')`
      await client`UPDATE email_messages SET ticket_id = id`
      expect(await countRecentAutomatedRepliesTo(1, 'jane@customer.example', '2026-12-03T10:00:00.000Z')).toBe(1)
      expect(await countRecentAutomatedRepliesTo(1, 'jane@customer.example', '2026-12-03T09:00:00.000Z')).toBe(1)
      expect(await countRecentAutomatedRepliesTo(1, 'jane@customer.example', '2026-12-03T08:00:00.000Z')).toBe(2)
    })
  })
})
