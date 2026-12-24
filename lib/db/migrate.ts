import { sql } from 'drizzle-orm'
import { getDb } from './drizzle'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

// Postgres error codes that mean "schema object already exists".
// Safe to skip — the DB is already in the desired state.
const ALREADY_EXISTS = new Set([
  '42P07', // relation already exists (CREATE TABLE)
  '42701', // column already exists (ALTER TABLE ADD COLUMN)
  '42710', // duplicate object (constraint/index name)
  '42P16', // index already exists
  '42712', // duplicate rule
])

// Drizzle wraps postgres errors: the outer Error has no .code; the postgres
// code lives on err.cause (or err.cause.cause, etc.). Walk the chain.
function pgErrorCode(err: unknown): string | undefined {
  if (!err || typeof err !== 'object') return undefined
  const e = err as Record<string, unknown>
  if (typeof e.code === 'string') return e.code
  return pgErrorCode(e.cause)
}

// Postgres refuses some statements inside a transaction block (CREATE INDEX
// CONCURRENTLY, VACUUM, ...). Every migration file runs in one, so such a
// statement can never be applied by this runner.
const ACTIVE_SQL_TRANSACTION = '25001'

// Fixed key for the advisory lock that serializes the runner across every
// process sharing this database. Any constant works as long as nothing else
// in the codebase takes the same advisory lock key.
export const MIGRATION_LOCK_KEY = 727_315_604_113

type Db = ReturnType<typeof getDb>
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0]

// Postgres breaks a lock cycle by cancelling one of the transactions in it. The
// advisory lock only serializes migration runners, so a schema change can still
// form a cycle with queries from an app instance that is serving traffic.
const DEADLOCK_DETECTED = '40P01'
const MAX_DEADLOCK_ATTEMPTS = 5

// A statement that waited LOCK_TIMEOUT for a lock and did not get it,
// typically because the previous deploy is still writing to that table. The
// file's transaction is rolled back in full, so it is safe to run again.
const LOCK_NOT_AVAILABLE = '55P03'
const MAX_LOCK_ATTEMPTS = 10
const LOCK_TIMEOUT = '5s'
const STATEMENT_TIMEOUT = '10min'

// The first migration file that gets STATEMENT_TIMEOUT from the runner. Older
// files were written when the runner set no statement limit, and some of them
// run for a long time on a large knowledge base (0043 fills in every article's
// vector and builds a vector index), so an install upgrading from an old
// version must still be able to apply them. Files are compared by the number
// their name starts with.
export const FIRST_TIME_LIMITED_MIGRATION = '0111_kb_answer_hash_index.sql'

function migrationNumber(file: string): number | null {
  const match = /^(\d+)_/.exec(file)
  return match ? Number(match[1]) : null
}

const FIRST_TIME_LIMITED_NUMBER = migrationNumber(FIRST_TIME_LIMITED_MIGRATION) as number

// A file whose name does not start with a number is not one of the older files,
// so it gets the limit.
function hasRunnerTimeLimit(file: string): boolean {
  const number = migrationNumber(file)
  return number === null || number >= FIRST_TIME_LIMITED_NUMBER
}

// Wait before retry number `attempt` (1-based) after a lock timeout: 1s, 2s,
// 4s, 8s, 16s, then 30s, each plus up to 1s of jitter so replicas that started
// together do not retry in step.
function lockRetryDelayMs(attempt: number): number {
  return Math.min(30_000, 1_000 * 2 ** (attempt - 1)) + Math.random() * 1_000
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

// Runs fn in a transaction that first takes the migration advisory lock.
//
// The lock is transaction-scoped (pg_advisory_xact_lock), not session-scoped:
// DATABASE_URL may point at a transaction-mode connection pooler, which hands
// each transaction to whichever server connection is free. A session lock
// taken through it can be released on a different server connection than the
// one holding it, or stay held by a pooled connection after this process is
// gone and block every later startup. A transaction-scoped lock lives on the
// one connection the pooler pins for the whole transaction and is released by
// COMMIT or ROLLBACK, including when the process dies mid-transaction, so it
// behaves the same behind a pooler and on a direct connection.
//
// Two failures roll the transaction back in full and leave nothing behind, so
// it is run again from the start: a deadlock (40P01), up to
// MAX_DEADLOCK_ATTEMPTS attempts, and a lock that was not granted within
// LOCK_TIMEOUT (55P03), up to MAX_LOCK_ATTEMPTS attempts with a growing wait.
// The other process is usually a request that finishes in moments, and failing
// here would stop the app from starting. `label` names the step in the log and
// in the error raised when the attempts run out. Any other error, including a
// statement timeout, is not retried.
async function withMigrationLock<T>(
  db: Db,
  label: string,
  fn: (tx: Tx) => Promise<T>
): Promise<T> {
  let deadlocks = 0
  let lockTimeouts = 0
  for (;;) {
    try {
      return await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(${MIGRATION_LOCK_KEY}::bigint)`)
        return fn(tx)
      })
    } catch (err) {
      const code = pgErrorCode(err)
      if (code === DEADLOCK_DETECTED && ++deadlocks < MAX_DEADLOCK_ATTEMPTS) {
        console.warn(
          `[migrate] ${label}: deadlock, retrying (attempt ${deadlocks + 1} of ${MAX_DEADLOCK_ATTEMPTS})`
        )
        await sleep(200 * deadlocks + Math.random() * 300)
        continue
      }
      if (code === LOCK_NOT_AVAILABLE && ++lockTimeouts < MAX_LOCK_ATTEMPTS) {
        console.warn(
          `[migrate] ${label}: could not get a lock within ${LOCK_TIMEOUT}, ` +
            `retrying (attempt ${lockTimeouts + 1} of ${MAX_LOCK_ATTEMPTS})`
        )
        await sleep(lockRetryDelayMs(lockTimeouts))
        continue
      }
      if (code === LOCK_NOT_AVAILABLE) {
        throw new Error(
          `[migrate] ${label}: gave up after ${lockTimeouts} attempts, each waiting more than ` +
            `${LOCK_TIMEOUT} for a lock another connection held.\n${String(err)}`,
          { cause: err }
        )
      }
      throw err
    }
  }
}

// Installs a trigger only when it is missing, disabled or defined differently
// from `ddl`. DROP TRIGGER locks its table against every other query, so doing
// it on each startup makes a new deploy contend with the one still serving.
// The hash of the definition that was installed is kept as the trigger's
// comment, and reading it takes no table lock.
//
// Each trigger gets its own transaction, so the runner never holds a lock on one
// table while it waits for another.
async function ensureTrigger(db: Db, table: string, name: string, ddl: string) {
  const fingerprint = `definition:${createHash('sha256').update(ddl.replace(/\s+/g, ' ').trim()).digest('hex')}`

  await withMigrationLock(db, name, async (tx) => {
    const current = (await tx.execute(sql`
      SELECT 1 FROM pg_trigger
      WHERE tgrelid = to_regclass(${table})
        AND tgname = ${name}
        AND tgenabled = 'O'
        AND obj_description(oid, 'pg_trigger') = ${fingerprint}
    `)) as unknown as unknown[]
    if (current.length > 0) return

    await tx.execute(sql.raw(ddl))
    await tx.execute(sql.raw(`COMMENT ON TRIGGER ${name} ON ${table} IS '${fingerprint}'`))
  })
}

// Applies one migration file inside the caller's locked transaction and
// records it. Returns false when another process already applied the file
// while this one waited for the lock.
async function applyFile(tx: Tx, file: string, statements: string[]): Promise<boolean> {
  const recorded = (await tx.execute(
    sql`SELECT 1 FROM __custom_migrations WHERE filename = ${file}`
  )) as unknown as unknown[]
  if (recorded.length > 0) return false

  // Bound how long each statement can wait for a lock and, from
  // FIRST_TIME_LIMITED_MIGRATION on, how long it can run. SET LOCAL lasts until
  // the file's transaction ends. A lock timeout is retried by withMigrationLock;
  // a statement timeout is not.
  await tx.execute(sql.raw(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`))
  if (hasRunnerTimeLimit(file)) {
    await tx.execute(sql.raw(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`))
  }

  for (const stmt of statements) {
    // Each statement runs under a savepoint. An error aborts the whole
    // transaction, so an "already exists" error can only be skipped by
    // rolling back to the savepoint taken just before the statement.
    await tx.execute(sql`SAVEPOINT migrate_statement`)
    try {
      await tx.execute(sql.raw(stmt))
    } catch (err) {
      const code = pgErrorCode(err)
      if (code && ALREADY_EXISTS.has(code)) {
        // Schema already in desired state — skip this statement and continue
        // with the rest of the file.
        await tx.execute(sql`ROLLBACK TO SAVEPOINT migrate_statement`)
        await tx.execute(sql`RELEASE SAVEPOINT migrate_statement`)
        continue
      }
      if (code === ACTIVE_SQL_TRANSACTION) {
        throw new Error(
          `[migrate] ${file} failed: it contains a statement that cannot run inside a ` +
            `transaction, and every migration file is applied in one. Rewrite it without ` +
            `that statement.\n${String(err)}`,
          { cause: err }
        )
      }
      throw new Error(`[migrate] ${file} failed:\n${String(err)}`, { cause: err })
    }
    await tx.execute(sql`RELEASE SAVEPOINT migrate_statement`)
  }

  await tx.execute(
    sql`INSERT INTO __custom_migrations (filename) VALUES (${file})`
  )
  return true
}

// Drizzle's journal-based migrate() only applies migrations registered in
// drizzle/meta/_journal.json. Our hand-written SQL files (0002+) were never
// added to the journal so migrate() silently skips them.
//
// This custom runner reads every *.sql file in ./drizzle/ (sorted by name),
// splits on Drizzle's "--> statement-breakpoint" markers, executes each
// statement individually, and skips "already exists" errors so the runner
// is idempotent even when transitioning from the old journal-based runner
// (which applied 0000 and 0001 but left no __custom_migrations record).
//
// Several app processes can start against the same database at once (more
// than one replica, or a new deploy overlapping the old one). Every write the
// runner makes happens in a transaction holding the migration advisory lock,
// so only one process changes the schema at a time:
// - each pending file is applied in its own transaction together with its
//   __custom_migrations row, so a file is applied completely or not at all —
//   a crash or a failing statement leaves no partial file behind, and the
//   next startup retries it from the beginning;
// - inside that transaction the file is checked again, so a process that
//   waited on the lock while another applied the file skips it instead of
//   running its statements a second time.
export async function runMigrations() {
  const db = getDb()

  await withMigrationLock(db, 'setup', async (tx) => {
    await tx.execute(sql`
      CREATE TABLE IF NOT EXISTS __custom_migrations (
        filename TEXT PRIMARY KEY,
        applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `)
  })

  const migrationsDir = path.resolve(process.cwd(), 'drizzle')
  const files = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort()

  // Read without the lock: rows are only ever added, so a file listed here is
  // applied for good. A file missing from it is re-checked under the lock in
  // applyFile before anything runs, which keeps an ordinary startup with
  // nothing pending from queueing on the lock once per file.
  const applied = await db.execute(
    sql`SELECT filename FROM __custom_migrations`
  ) as unknown as { filename: string }[]
  const appliedSet = new Set(applied.map((r) => r.filename))

  for (const file of files) {
    if (appliedSet.has(file)) continue

    const content = fs.readFileSync(path.join(migrationsDir, file), 'utf8')

    // Split on Drizzle's statement-breakpoint markers and execute each statement
    // individually. This lets us skip "already exists" errors per-statement
    // rather than aborting the whole migration.
    const statements = content
      .split('--> statement-breakpoint')
      .map((s) => s.trim())
      .filter(Boolean)

    console.log(`[migrate] applying ${file}`)
    const didApply = await withMigrationLock(db, file, (tx) => applyFile(tx, file, statements))
    console.log(didApply ? `[migrate] ${file} done` : `[migrate] ${file} already applied by another process`)
  }

  // Everything below is idempotent, but two processes running it at once can
  // still collide (concurrent CREATE OR REPLACE FUNCTION on the same object
  // fails with "tuple concurrently updated"), so it runs under the same lock.
  // Row-level security and the trigger functions lock no table that already has
  // them; the triggers themselves are installed one at a time afterwards.
  await withMigrationLock(db, 'row-level security and trigger functions', async (tx) => {
    // Enables row-level security on every table in public that doesn't have it
    // yet, run after migrations so newly-created tables are covered too. The
    // app connects as a role that may not own every table (managed Postgres
    // sometimes provisions tables under a separate admin role) — skip a table
    // the connected role can't alter instead of failing startup. This only
    // flips the switch; it defines no policies and does not FORCE row
    // security on the table owner, so those stay the app's responsibility.
    await tx.execute(sql`
      DO $$
      DECLARE
        r RECORD;
      BEGIN
        FOR r IN
          SELECT tablename FROM pg_tables
          WHERE schemaname = 'public' AND NOT rowsecurity
        LOOP
          BEGIN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', r.tablename);
          EXCEPTION WHEN insufficient_privilege THEN
            CONTINUE;
          END;
        END LOOP;
      END $$;
    `)

    // Trigger function: fires pg_notify('config_changed') whenever the
    // integrations table is written. The bot LISTENs on this channel and
    // hot-swaps its config without polling.
    await tx.execute(sql`
      CREATE OR REPLACE FUNCTION notify_config_changed()
      RETURNS trigger AS $$
      BEGIN
        PERFORM pg_notify('config_changed', '{}');
        RETURN COALESCE(NEW, OLD);
      END;
      $$ LANGUAGE plpgsql;
    `)

    // Trigger function: fires pg_notify('member_joined', org_id) on every new
    // membership INSERT. The SSE endpoint /api/events/stream LISTENs and pushes
    // the event to the owner's settings page so the team list updates in real time.
    await tx.execute(sql`
      CREATE OR REPLACE FUNCTION notify_member_joined()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_notify('member_joined', NEW.org_id::text);
        RETURN NEW;
      END;
      $$;
    `)

    // Trigger function: fires the same member_joined notification when an
    // invitation is accepted without inserting a new membership row — the
    // case where the accepting user is already a member of the invited org
    // (a re-clicked link, testing the flow as the org's own owner). That path
    // still needs to consume the invitation (see acceptInviteAction), and
    // without this trigger the Settings page's Pending Invites list would
    // only ever clear on the next full page load instead of live, unlike
    // every other invite-acceptance path.
    await tx.execute(sql`
      CREATE OR REPLACE FUNCTION notify_invite_accepted()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.accepted_at IS NOT NULL AND OLD.accepted_at IS NULL THEN
          PERFORM pg_notify('member_joined', NEW.org_id::text);
        END IF;
        RETURN NEW;
      END;
      $$;
    `)

    // Trigger function: fires pg_notify('data_changed', org_id) whenever a
    // ticket or notification row changes. The dashboard SSE stream
    // (/api/events/stream) LISTENs and pushes a single refresh to open
    // dashboard tabs for that org, replacing a fixed 5-second client poll that
    // re-ran every dashboard query whether or not anything had changed. Payload
    // is the org_id so the stream only wakes the right tenant. A single ingest
    // touches tickets and notifications across several separate transactions, so
    // one message produces several data_changed notifications — Postgres only
    // de-dups identical (channel, payload) pairs within one transaction, not
    // across them. The dashboard client debounces the resulting refresh; do not
    // rely on server-side collapsing here.
    await tx.execute(sql`
      CREATE OR REPLACE FUNCTION notify_data_changed()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_notify('data_changed', COALESCE(NEW.org_id, OLD.org_id)::text);
        RETURN COALESCE(NEW, OLD);
      END;
      $$;
    `)

    // Trigger function: fires pg_notify('kb_sync_job_queued', id) whenever a
    // kb_sync_jobs row becomes queued — a fresh enqueue from "Sync now" or the
    // GitHub push webhook, or the bot's stuck-job sweep requeuing a crashed run.
    // The bot LISTENs on this channel (same connection as config_changed/
    // member_joined/data_changed) and claims the job immediately, replacing an
    // unconditional 15-second poll that ran forever regardless of whether any
    // job existed — on serverless Postgres that kept the database
    // compute from ever autosuspending. A coarse periodic sweep remains as a
    // safety net for a missed NOTIFY or a job stuck in `running`.
    await tx.execute(sql`
      CREATE OR REPLACE FUNCTION notify_kb_sync_job_queued()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM pg_notify('kb_sync_job_queued', NEW.id::text);
        RETURN NEW;
      END;
      $$;
    `)
  })

  await ensureTrigger(db, 'integrations', 'trg_config_changed', `
    DROP TRIGGER IF EXISTS trg_config_changed ON integrations;
    CREATE TRIGGER trg_config_changed
      AFTER INSERT OR UPDATE OR DELETE ON integrations
      FOR EACH ROW EXECUTE FUNCTION notify_config_changed();
  `)

  // Per-guild channel picks (Settings → Discord, OAuth-connected servers)
  // live in discord_guilds, not integrations — without this trigger, saving
  // a channel selection there never notified the running bot, so the
  // change only took effect after a manual restart. See discord-bot.mdx's
  // Config hot-reload section, which claimed this already worked.
  await ensureTrigger(db, 'discord_guilds', 'trg_config_changed_discord_guilds', `
    DROP TRIGGER IF EXISTS trg_config_changed_discord_guilds ON discord_guilds;
    CREATE TRIGGER trg_config_changed_discord_guilds
      AFTER INSERT OR UPDATE OR DELETE ON discord_guilds
      FOR EACH ROW EXECUTE FUNCTION notify_config_changed();
  `)

  await ensureTrigger(db, 'memberships', 'trg_member_joined', `
    DROP TRIGGER IF EXISTS trg_member_joined ON memberships;
    CREATE TRIGGER trg_member_joined
      AFTER INSERT ON memberships
      FOR EACH ROW EXECUTE FUNCTION notify_member_joined();
  `)

  await ensureTrigger(db, 'invitations', 'trg_invite_accepted', `
    DROP TRIGGER IF EXISTS trg_invite_accepted ON invitations;
    CREATE TRIGGER trg_invite_accepted
      AFTER UPDATE ON invitations
      FOR EACH ROW EXECUTE FUNCTION notify_invite_accepted();
  `)

  await ensureTrigger(db, 'tickets', 'trg_data_changed_tickets', `
    DROP TRIGGER IF EXISTS trg_data_changed_tickets ON tickets;
    CREATE TRIGGER trg_data_changed_tickets
      AFTER INSERT OR UPDATE OR DELETE ON tickets
      FOR EACH ROW EXECUTE FUNCTION notify_data_changed();
  `)

  // INSERT OR DELETE only: marking notifications read is a bulk UPDATE
  // driven by a user action already on the page, so refreshing off it adds
  // load with nothing new to show.
  await ensureTrigger(db, 'notifications', 'trg_data_changed_notifications', `
    DROP TRIGGER IF EXISTS trg_data_changed_notifications ON notifications;
    CREATE TRIGGER trg_data_changed_notifications
      AFTER INSERT OR DELETE ON notifications
      FOR EACH ROW EXECUTE FUNCTION notify_data_changed();
  `)

  await ensureTrigger(db, 'kb_sync_jobs', 'trg_kb_sync_job_queued_insert', `
    DROP TRIGGER IF EXISTS trg_kb_sync_job_queued_insert ON kb_sync_jobs;
    CREATE TRIGGER trg_kb_sync_job_queued_insert
      AFTER INSERT ON kb_sync_jobs
      FOR EACH ROW WHEN (NEW.status = 'queued')
      EXECUTE FUNCTION notify_kb_sync_job_queued();
  `)

  await ensureTrigger(db, 'kb_sync_jobs', 'trg_kb_sync_job_queued_update', `
    DROP TRIGGER IF EXISTS trg_kb_sync_job_queued_update ON kb_sync_jobs;
    CREATE TRIGGER trg_kb_sync_job_queued_update
      AFTER UPDATE ON kb_sync_jobs
      FOR EACH ROW WHEN (NEW.status = 'queued' AND OLD.status IS DISTINCT FROM 'queued')
      EXECUTE FUNCTION notify_kb_sync_job_queued();
  `)
}
