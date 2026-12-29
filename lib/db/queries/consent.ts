import { lt, sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { consentEvents } from '../schema'
import type { ConsentRecord } from '@/lib/analytics/consent'

/** Stores one banner answer and drops records past their three years. */
export async function recordConsent(record: ConsentRecord): Promise<void> {
  const db = getDb()
  await db.insert(consentEvents).values(record)
  await db.delete(consentEvents).where(lt(consentEvents.createdAt, sql`now() - interval '3 years'`))
}
