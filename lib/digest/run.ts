/**
 * The daily email runner (#833). The bot calls it through /api/digest/run
 * once a day at the send time (lib/digest/schedule.ts), and again 5 minutes
 * later while the result says `retryPending`. Each call is one sweep in two
 * phases, inside a time budget (DIGEST_SWEEP_BUDGET_MS). Whatever a sweep has
 * no time for is picked up by the next one.
 *
 * Phase 1, claim and build. For every workspace whose daily email is due, one
 * transaction claims the (workspace, local date) run, works out who gets it
 * and what it says, freezes those counts on the run, marks the leads and
 * canary alerts it reports, and writes one pending delivery per recipient.
 * Claim and build commit together: a sweep that crashes halfway leaves no
 * half-built run behind, and the next sweep simply tries again.
 *
 * Phase 2, send. Every pending or failed delivery of a run for the
 * workspace's current local date is claimed with a conditional update, so two
 * sweeps never send the same delivery, and a failed one is retried no sooner
 * than DIGEST_RETRY_GAP_MS later, at most MAX_DIGEST_ATTEMPTS times. Right
 * before each send the recipient is checked again, so someone who left the
 * workspace or turned the email off since the build gets nothing. The email
 * is rebuilt from the counts frozen on the run, never recomputed. A delivery
 * still failed when its local day ends is left as it is: the next day's run
 * does not resend it.
 *
 * Nothing is lost when a run reaches nobody. Each lead and canary a run
 * reports carries that run's id. When the next run is built, every earlier
 * run that ended without a single sent delivery hands its leads and canaries
 * back, so the new run counts them again.
 *
 * The "since the last email" lines stop DIGEST_COMMIT_LAG_MS before the build
 * and the next run starts where the last one that reached someone stopped,
 * so a row committed a little after its own timestamp still lands in exactly
 * one window.
 *
 * Logs carry ids only. Never an address, and never counts tied to a person.
 */

import { and, asc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm'
import { getDb } from '@/lib/db/drizzle'
import { digestDeliveries, digestRuns, kbCanaryQuestions, orgs, widgetLeads } from '@/lib/db/schema'
import { computeDigestCounts, EMPTY_DIGEST_COUNTS, isEmptyDigest, type DigestCounts } from '@/lib/digest/lines'
import { getDigestRecipient, getDigestRecipients, type DbOrTx } from '@/lib/digest/recipients'
import { digestDue, type DigestDays, type DigestSchedule } from '@/lib/digest/schedule'
import { dailyDigestEmail } from '@/lib/email/daily-digest'
import { sendSystemEmail, systemEmailConfigured } from '@/lib/email/system'
import { logger } from '@/lib/logger'

const MOD = 'digest/run'

/** Sends tried per delivery before it is given up on. */
export const MAX_DIGEST_ATTEMPTS = 5

/** The shortest wait before a failed delivery is tried again. */
export const DIGEST_RETRY_GAP_MS = 5 * 60 * 1000

/**
 * How long one sweep may run. Phase 1 starts no new build after half of it,
 * and phase 2 starts no new send once it has passed. A sweep that stops
 * early reports `retryPending`, so the bot calls again a few minutes later
 * and that sweep handles what this one left.
 */
export const DIGEST_SWEEP_BUDGET_MS = 90_000

/** The shortest gap between two sends, to stay under the mail provider's per-second limit. */
export const DIGEST_SEND_INTERVAL_MS = 600

/**
 * How far before the build the "since the last email" lines stop. A row is
 * stamped when its transaction runs but only visible once it commits; this
 * gives a slow commit two minutes to land before its window is counted.
 */
export const DIGEST_COMMIT_LAG_MS = 2 * 60 * 1000

/**
 * How far back the send phase looks for runs. A run for a workspace's current
 * local date was built after that date's local midnight, so never more than a
 * day (plus a daylight-saving hour) ago; the exact local date check follows.
 */
const SEND_LOOKBACK_MS = 48 * 60 * 60 * 1000

/** How far back `retryPending` looks for runs with deliveries still to send. */
const OPEN_LOOKBACK_MS = 24 * 60 * 60 * 1000

export interface DigestSweepResult {
  /** Runs claimed and recorded this sweep, whatever their outcome. */
  claimed: number
  /** Of those, runs that had something to report and recipients for it. */
  built: number
  /** Deliveries sent. */
  sent: number
  /** Deliveries whose send failed this sweep (tried again later that day). */
  failed: number
  /** Deliveries dropped because the person no longer gets the email. */
  skipped: number
  /**
   * True when a later sweep today has work to do: this one ran out of time,
   * a due workspace's build rolled back and no other sweep has built that
   * run, or a delivery of today's run is still pending, or failed with tries
   * left. The bot calls again soon when it is set.
   */
  retryPending: boolean
}

/** Overrides for one sweep. Tests use them to run fast on a fake clock. */
export interface DigestSweepOptions {
  budgetMs?: number
  sendIntervalMs?: number
  /** A monotonic clock in milliseconds. */
  clock?: () => number
  sleep?: (ms: number) => Promise<void>
}

interface Sweep {
  db: Db
  now: Date
  result: DigestSweepResult
  /** Milliseconds since the sweep started. */
  elapsed: () => number
  budgetMs: number
  /** Waits until the next send is allowed. */
  pace: () => Promise<void>
  /** Set when a phase ran out of time and left work for a later sweep. */
  leftWork: boolean
  /** Due runs whose build rolled back this sweep (a conflict or an error). */
  unbuilt: { orgId: number; localDate: string }[]
}

type Db = ReturnType<typeof getDb>

/** Delivery statuses that may still be sent. */
const OPEN: ('pending' | 'failed')[] = ['pending', 'failed']

type BuildOutcome = 'already_claimed' | 'no_recipients' | 'skipped_empty' | 'built'

export async function runDailyDigests(
  now = new Date(),
  options: DigestSweepOptions = {}
): Promise<DigestSweepResult> {
  const result: DigestSweepResult = { claimed: 0, built: 0, sent: 0, failed: 0, skipped: 0, retryPending: false }
  // Building moves the lead and canary markers. With no way to send, those
  // items would be marked as reported to nobody and never listed again, so
  // nothing is built until email is configured.
  if (!systemEmailConfigured()) {
    logger.info('daily email sweep skipped: no email service configured', { module: MOD })
    return result
  }

  const clock = options.clock ?? (() => performance.now())
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const sendIntervalMs = options.sendIntervalMs ?? DIGEST_SEND_INTERVAL_MS
  const startedAt = clock()
  let lastSendAt: number | null = null

  const sweep: Sweep = {
    db: getDb(),
    now,
    result,
    elapsed: () => clock() - startedAt,
    budgetMs: options.budgetMs ?? DIGEST_SWEEP_BUDGET_MS,
    pace: async () => {
      if (lastSendAt !== null) {
        const wait = lastSendAt + sendIntervalMs - clock()
        if (wait > 0) await sleep(wait)
      }
      lastSendAt = clock()
    },
    leftWork: false,
    unbuilt: [],
  }
  await claimAndBuild(sweep)
  await sendDeliveries(sweep)
  result.retryPending =
    sweep.leftWork || (await anyStillUnclaimed(sweep.db, sweep.unbuilt)) || (await hasOpenDeliveryToday(sweep.db, now))
  return result
}

// digest_days is limited to the DigestDays values by a CHECK constraint (migration 0104).
function scheduleOf(row: { days: string }): DigestSchedule {
  return { days: row.days as DigestDays }
}

/** The Postgres error code on a driver error, or on the error it wraps. */
function pgErrorCode(error: unknown): string | null {
  let current: unknown = error
  for (let depth = 0; depth < 3 && current && typeof current === 'object'; depth++) {
    const code = (current as { code?: unknown }).code
    if (typeof code === 'string') return code
    current = (current as { cause?: unknown }).cause
  }
  return null
}

// Raised under REPEATABLE READ when another connection committed the same
// claim, or changed a row this build writes, after its snapshot was taken.
const SERIALIZATION_FAILURE = '40001'

async function claimAndBuild(sweep: Sweep): Promise<void> {
  const { db, now, result } = sweep
  const orgRows = await db
    .select({ id: orgs.id, days: orgs.digestDays })
    .from(orgs)
    .where(isNull(orgs.deletedAt))
    .orderBy(asc(orgs.id))

  const due: { orgId: number; localDate: string }[] = []
  for (const row of orgRows) {
    try {
      const { due: isDue, localDate } = digestDue(now, scheduleOf(row))
      if (isDue) due.push({ orgId: row.id, localDate })
    } catch (error) {
      logger.error('daily email schedule could not be read for a workspace', { module: MOD, orgId: row.id, error })
    }
  }
  if (due.length === 0) return

  // Retry sweeps later in the day find today's run already there. Skipping
  // those here saves opening a transaction per workspace per sweep; the
  // claim below is still what decides. Filtered by local date only (a
  // handful of values at most), never by a list of workspaces, so the query
  // stays the same size however many there are.
  const existing = await db
    .select({ orgId: digestRuns.orgId, localDate: digestRuns.localDate })
    .from(digestRuns)
    .innerJoin(orgs, eq(orgs.id, digestRuns.orgId))
    .where(and(isNull(orgs.deletedAt), inArray(digestRuns.localDate, [...new Set(due.map((d) => d.localDate))])))
  const claimed = new Set(existing.map((r) => `${r.orgId}:${r.localDate}`))

  for (const { orgId, localDate } of due) {
    if (claimed.has(`${orgId}:${localDate}`)) continue
    // Half the budget is for building; the rest is left for sending.
    if (sweep.elapsed() > sweep.budgetMs / 2) {
      logger.info('daily email sweep out of build time; the next sweep continues', { module: MOD })
      sweep.leftWork = true
      return
    }
    try {
      const outcome = await buildRun(db, orgId, localDate, now)
      if (outcome === 'no_recipients' || outcome === 'skipped_empty' || outcome === 'built') result.claimed += 1
      if (outcome === 'built') result.built += 1
      if (outcome === 'no_recipients' || outcome === 'skipped_empty') {
        logger.info(`daily email not sent: ${outcome}`, { module: MOD, orgId, localDate })
      }
    } catch (error) {
      if (pgErrorCode(error) === SERIALIZATION_FAILURE) {
        // Rolled back whole; a later sweep sees the other side's result.
        logger.info('daily email build conflicted with another sweep, will retry', { module: MOD, orgId, localDate })
        sweep.unbuilt.push({ orgId, localDate })
        continue
      }
      // The transaction rolled back, claim included, so the next sweep retries.
      logger.error('daily email build failed for a workspace', { module: MOD, orgId, localDate, error })
      sweep.unbuilt.push({ orgId, localDate })
    }
  }
}

/**
 * Claims and builds one workspace's run for `localDate` in one transaction.
 *
 * The transaction runs at REPEATABLE READ, so every statement in it sees the
 * same snapshot of the database. That is what makes the frozen counts and
 * the markers describe exactly the same rows: computeDigestCounts counts the
 * leads with no notified_at and the canaries alerted but not yet reported,
 * and the UPDATEs that follow mark those rows and no others. A lead saved, or
 * a canary moved into drift, by another connection after the snapshot is
 * invisible to both, so it is neither counted nor marked and the next run
 * reports it. Bounding the UPDATE by id or created_at instead would not be
 * enough under READ COMMITTED: a lead's id and created_at are fixed when its
 * INSERT starts, but it only becomes visible when that transaction commits,
 * which can be after the count. If another connection changes a row this
 * build marks after the snapshot, Postgres refuses the UPDATE with a
 * serialization failure, the whole build rolls back, and the next sweep
 * builds it again from fresh data.
 *
 * Before counting, it hands back the leads and canaries of earlier runs that
 * reached nobody (releaseUnsentMarkers), so this run counts them again.
 */
async function buildRun(db: Db, orgId: number, localDate: string, now: Date): Promise<BuildOutcome> {
  return db.transaction(
    async (tx) => {
      const [claim] = await tx
        .insert(digestRuns)
        .values({ orgId, localDate, status: 'building' })
        .onConflictDoNothing({ target: [digestRuns.orgId, digestRuns.localDate] })
        .returning({ id: digestRuns.id })
      if (!claim) return 'already_claimed'

      await releaseUnsentMarkers(tx, orgId, claim.id)

      const recipients = await getDigestRecipients(orgId, tx)
      if (recipients.length === 0) {
        // No counts, no window, no markers: everything waits for the first
        // run someone can receive.
        await tx.update(digestRuns).set({ status: 'no_recipients' }).where(eq(digestRuns.id, claim.id))
        return 'no_recipients'
      }

      const windowStart = await digestWindowStart(tx, orgId)
      // The window lines stop a little before now; the next window starts
      // exactly here (see DIGEST_COMMIT_LAG_MS). computeDigestCounts only
      // uses its last argument as the end of those windows.
      const windowEnd = new Date(now.getTime() - DIGEST_COMMIT_LAG_MS)
      const counts = await computeDigestCounts(tx, orgId, windowStart, windowEnd)
      if (isEmptyDigest(counts)) {
        // built_at stays NULL: this run reached nobody, so it does not move
        // the next window.
        await tx
          .update(digestRuns)
          .set({ status: 'skipped_empty', windowStart, windowEnd })
          .where(eq(digestRuns.id, claim.id))
        return 'skipped_empty'
      }

      await tx
        .update(digestRuns)
        .set({ status: 'built', counts: { ...counts }, windowStart, windowEnd, builtAt: now })
        .where(eq(digestRuns.id, claim.id))
      await tx
        .update(widgetLeads)
        .set({ notifiedAt: now, digestRunId: claim.id })
        .where(and(eq(widgetLeads.orgId, orgId), isNull(widgetLeads.notifiedAt)))
      await tx
        .update(kbCanaryQuestions)
        .set({ driftReportedAt: now.toISOString(), driftReportedRunId: claim.id })
        .where(
          and(
            eq(kbCanaryQuestions.orgId, orgId),
            eq(kbCanaryQuestions.driftState, 'alerted'),
            isNull(kbCanaryQuestions.driftReportedAt)
          )
        )
      await tx
        .insert(digestDeliveries)
        .values(recipients.map((r) => ({ runId: claim.id, userId: r.userId, status: 'pending' as const })))
      return 'built'
    },
    { isolationLevel: 'repeatable read' }
  )
}

/**
 * Clears the markers that earlier runs of this workspace set but never
 * delivered: runs that were built and have no sent delivery. Those runs are
 * finished. Their deliveries are only sent on their own local date, and this
 * run is for a different one (one run per workspace per local date), so none
 * of them can still go out. Leads the older per-event emails marked carry no
 * run id and stay marked.
 *
 * Their open deliveries are closed as 'skipped' too, so a released run can
 * never send later, even if its date becomes current again or a sweep that
 * read it just before midnight is still finishing. The send
 * path only writes its result onto a delivery whose status is pending or failed.
 */
async function releaseUnsentMarkers(tx: DbOrTx, orgId: number, currentRunId: number): Promise<void> {
  const unsentRuns = sql`
    SELECT r.id FROM digest_runs r
    WHERE r.org_id = ${orgId}
      AND r.id <> ${currentRunId}
      AND r.status = 'built'
      AND NOT EXISTS (SELECT 1 FROM digest_deliveries d WHERE d.run_id = r.id AND d.status = 'sent')
  `
  await tx
    .update(digestDeliveries)
    .set({ status: 'skipped' })
    .where(and(sql`${digestDeliveries.runId} IN (${unsentRuns})`, inArray(digestDeliveries.status, OPEN)))
  await tx
    .update(widgetLeads)
    .set({ notifiedAt: null, digestRunId: null })
    .where(and(eq(widgetLeads.orgId, orgId), sql`${widgetLeads.digestRunId} IN (${unsentRuns})`))
  await tx
    .update(kbCanaryQuestions)
    .set({ driftReportedAt: null, driftReportedRunId: null })
    .where(and(eq(kbCanaryQuestions.orgId, orgId), sql`${kbCanaryQuestions.driftReportedRunId} IN (${unsentRuns})`))
}

/**
 * Where the "since the last email" lines start: the stored window end of the
 * latest run that reached at least one person, or the workspace's
 * digest_since when none has, whichever is later.
 */
async function digestWindowStart(tx: DbOrTx, orgId: number): Promise<Date> {
  const [row] = await tx
    .select({
      start: sql<Date>`greatest(${orgs.digestSince}, (
        SELECT max(r.window_end) FROM digest_runs r
        WHERE r.org_id = ${orgs.id}
          AND EXISTS (SELECT 1 FROM digest_deliveries d WHERE d.run_id = r.id AND d.status = 'sent')
      ))`.mapWith(orgs.digestSince),
    })
    .from(orgs)
    .where(eq(orgs.id, orgId))
  if (!row) throw new Error(`workspace ${orgId} not found while building its daily email`)
  return row.start
}

/** The run's frozen counts as DigestCounts. A missing or odd value reads as 0. */
function frozenCounts(stored: Record<string, number> | null): DigestCounts {
  const counts: DigestCounts = { ...EMPTY_DIGEST_COUNTS }
  for (const key of Object.keys(EMPTY_DIGEST_COUNTS) as (keyof DigestCounts)[]) {
    const value = stored?.[key]
    counts[key] = typeof value === 'number' && Number.isFinite(value) ? value : 0
  }
  return counts
}

async function sendDeliveries(sweep: Sweep): Promise<void> {
  const { db, now, result } = sweep
  const candidates = await db
    .select({
      deliveryId: digestDeliveries.id,
      userId: digestDeliveries.userId,
      runId: digestRuns.id,
      localDate: digestRuns.localDate,
      counts: digestRuns.counts,
      orgId: orgs.id,
      orgName: orgs.name,
      days: orgs.digestDays,
    })
    .from(digestDeliveries)
    .innerJoin(digestRuns, eq(digestRuns.id, digestDeliveries.runId))
    .innerJoin(orgs, eq(orgs.id, digestRuns.orgId))
    .where(
      and(
        inArray(digestDeliveries.status, OPEN),
        lt(digestDeliveries.attempts, MAX_DIGEST_ATTEMPTS),
        eq(digestRuns.status, 'built'),
        gt(digestRuns.builtAt, new Date(now.getTime() - SEND_LOOKBACK_MS))
      )
    )
    .orderBy(asc(digestDeliveries.id))

  for (const candidate of candidates) {
    const { deliveryId, runId, orgId } = candidate
    let localDate: string
    try {
      localDate = digestDue(now, scheduleOf(candidate)).localDate
    } catch (error) {
      logger.error('daily email schedule could not be read for a workspace', { module: MOD, orgId, error })
      continue
    }
    // Only today's run, in the workspace's own zone. Older ones expire.
    if (candidate.localDate !== localDate) continue

    // Out of time: stop before claiming, so the rest wait untouched for the
    // next sweep.
    if (sweep.elapsed() >= sweep.budgetMs) {
      logger.info('daily email sweep out of send time; the next sweep continues', { module: MOD })
      sweep.leftWork = true
      return
    }

    const [mine] = await db
      .update(digestDeliveries)
      .set({ attempts: sql`${digestDeliveries.attempts} + 1`, lastAttemptAt: now })
      .where(
        and(
          eq(digestDeliveries.id, deliveryId),
          inArray(digestDeliveries.status, OPEN),
          lt(digestDeliveries.attempts, MAX_DIGEST_ATTEMPTS),
          or(
            isNull(digestDeliveries.lastAttemptAt),
            lt(digestDeliveries.lastAttemptAt, new Date(now.getTime() - DIGEST_RETRY_GAP_MS))
          )
        )
      )
      .returning({ attempts: digestDeliveries.attempts })
    // Another sweep has it, or it was tried too recently.
    if (!mine) continue

    const logContext = { module: MOD, orgId, runId, deliveryId, attempt: mine.attempts }
    // Writes the result only while the delivery is pending or failed. A run handed
    // back by a later build (releaseUnsentMarkers) closes its deliveries, and
    // that wins over whatever this send reports.
    const finish = async (set: { status: 'sent'; sentAt: Date } | { status: 'failed' | 'skipped' }) => {
      const [row] = await db
        .update(digestDeliveries)
        .set(set)
        .where(and(eq(digestDeliveries.id, deliveryId), inArray(digestDeliveries.status, OPEN)))
        .returning({ id: digestDeliveries.id })
      if (!row) logger.info('daily email delivery was closed while it was being sent', logContext)
      return row !== undefined
    }
    try {
      const outcome = await sendOne(db, candidate, sweep.pace)
      if (outcome === 'sent') {
        // A crash between the send and this write leaves the delivery open, so it may be sent again after the retry gap.
        if (await finish({ status: 'sent', sentAt: now })) result.sent += 1
      } else if (outcome === 'skipped') {
        if (await finish({ status: 'skipped' })) result.skipped += 1
      } else {
        logger.warn('daily email was not sent', logContext)
        if (await finish({ status: 'failed' })) result.failed += 1
      }
    } catch (error) {
      logger.error('daily email send failed', { ...logContext, error })
      try {
        if (await finish({ status: 'failed' })) result.failed += 1
      } catch (markError) {
        logger.error('daily email delivery could not be marked failed', { ...logContext, error: markError })
      }
    }
  }
}

/**
 * Whether any of these rolled-back builds is still without a run. A build
 * that lost to another sweep usually finds the other sweep built it; one
 * that failed, or lost to an unrelated write, needs a later sweep.
 */
async function anyStillUnclaimed(db: Db, unbuilt: { orgId: number; localDate: string }[]): Promise<boolean> {
  if (unbuilt.length === 0) return false
  const rows = await db
    .select({ orgId: digestRuns.orgId, localDate: digestRuns.localDate })
    .from(digestRuns)
    .where(
      and(
        inArray(digestRuns.orgId, [...new Set(unbuilt.map((u) => u.orgId))]),
        inArray(digestRuns.localDate, [...new Set(unbuilt.map((u) => u.localDate))])
      )
    )
  const claimed = new Set(rows.map((r) => `${r.orgId}:${r.localDate}`))
  return unbuilt.some((u) => !claimed.has(`${u.orgId}:${u.localDate}`))
}

/**
 * Whether a later sweep today could still send something: a delivery of a
 * run built in the last day, for its workspace's current local date (the
 * only runs the send phase sends), that is pending, or failed with tries
 * left. A delivery tried too recently to retry counts too: it is due again
 * after DIGEST_RETRY_GAP_MS.
 */
async function hasOpenDeliveryToday(db: Db, now: Date): Promise<boolean> {
  const rows = await db
    .selectDistinct({ localDate: digestRuns.localDate, days: orgs.digestDays })
    .from(digestDeliveries)
    .innerJoin(digestRuns, eq(digestRuns.id, digestDeliveries.runId))
    .innerJoin(orgs, eq(orgs.id, digestRuns.orgId))
    .where(
      and(
        inArray(digestDeliveries.status, OPEN),
        lt(digestDeliveries.attempts, MAX_DIGEST_ATTEMPTS),
        eq(digestRuns.status, 'built'),
        gt(digestRuns.builtAt, new Date(now.getTime() - OPEN_LOOKBACK_MS)),
        isNull(orgs.deletedAt)
      )
    )
  return rows.some((row) => {
    try {
      return digestDue(now, scheduleOf(row)).localDate === row.localDate
    } catch {
      return false
    }
  })
}

async function sendOne(
  db: Db,
  d: { userId: number; orgId: number; orgName: string; runId: number; deliveryId: number; counts: Record<string, number> | null },
  pace: () => Promise<void>
): Promise<'sent' | 'failed' | 'skipped'> {
  // Eligibility, address and footer kind in one read, by the same rule the
  // build used, so someone who left or opted out since then gets nothing.
  const recipient = await getDigestRecipient(d.orgId, d.userId, db)
  if (!recipient) return 'skipped'

  const email = dailyDigestEmail({
    orgId: d.orgId,
    orgName: d.orgName,
    counts: frozenCounts(d.counts),
    kind: recipient.kind,
  })
  // A built run always has something to report; this only guards the type.
  if (!email) return 'skipped'

  await pace()
  const ok = await sendSystemEmail({
    label: 'daily digest',
    to: recipient.email,
    subject: email.subject,
    blocks: email.blocks,
    logContext: { orgId: d.orgId, runId: d.runId, deliveryId: d.deliveryId },
  })
  return ok ? 'sent' : 'failed'
}
