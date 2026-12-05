import fs from 'node:fs'
import path from 'node:path'
import { getTableName } from 'drizzle-orm'
import { getTableConfig, type PgTable } from 'drizzle-orm/pg-core'
import { build } from 'esbuild'
import { describe, expect, it } from 'vitest'
import { digestDeliveries, digestRuns, kbCanaryQuestions, widgetDailyLimitEvents, widgetLeads } from '@/lib/db/schema'

/**
 * Wiring around the daily email (drizzle/0104, drizzle/0105, bot/index.ts)
 * that the behaviour tests do not reach:
 *
 * - the runner applies drizzle/*.sql sorted by name (lib/db/migrate.ts), so
 *   0104 and 0105 must sort after every migration that creates a table they
 *   alter or reference, and 0104 before 0105;
 * - the foreign keys and ON DELETE actions in schema.ts must match the ones
 *   0105 creates, or Drizzle and the database disagree about what a delete
 *   removes (the PostgreSQL tests only exercise the migration's side);
 * - the bot calls /api/digest/run and nothing calls the removed
 *   /api/widget/lead-notifications/run route any more;
 * - the bundled bot (pnpm bot:build) actually contains the schedule module;
 * - the schedule reads no environment variable the compose files do not
 *   already pass to the bot.
 */

const root = process.cwd()
const read = (rel: string) => fs.readFileSync(path.join(root, rel), 'utf8')

const migrationFiles = fs
  .readdirSync(path.join(root, 'drizzle'))
  .filter((f) => f.endsWith('.sql'))
  .sort()

const SETTINGS = '0104_daily_digest_settings.sql'
const RUNS = '0105_daily_digest_runs.sql'

function fileCreating(table: string): string {
  const re = new RegExp(`CREATE TABLE (IF NOT EXISTS )?"?${table}"?\\s*\\(`)
  const found = migrationFiles.filter((f) => re.test(read(`drizzle/${f}`)))
  expect(found, `exactly one migration should create ${table}`).toHaveLength(1)
  return found[0]
}

describe('daily email migrations run in an order that works', () => {
  it('applies 0104 before 0105', () => {
    expect(migrationFiles).toContain(SETTINGS)
    expect(migrationFiles).toContain(RUNS)
    expect(migrationFiles.indexOf(SETTINGS)).toBeLessThan(migrationFiles.indexOf(RUNS))
  })

  it('applies 0104 after the migration that creates orgs and memberships', () => {
    for (const table of ['orgs', 'memberships']) {
      expect(migrationFiles.indexOf(fileCreating(table))).toBeLessThan(migrationFiles.indexOf(SETTINGS))
    }
  })

  it('applies 0105 after every migration that creates a table it references or alters', () => {
    for (const table of ['orgs', 'users', 'widget_leads', 'kb_canary_questions']) {
      expect(migrationFiles.indexOf(fileCreating(table))).toBeLessThan(migrationFiles.indexOf(RUNS))
    }
  })

  it('creates the daily email tables only in 0105', () => {
    for (const table of ['digest_runs', 'digest_deliveries', 'widget_daily_limit_events']) {
      expect(fileCreating(table)).toBe(RUNS)
    }
  })
})

describe('schema.ts and 0105 agree on every daily email foreign key', () => {
  const runsSql = read(`drizzle/${RUNS}`)

  // Every foreign key the schema declares on a column 0105 creates.
  const cases: { table: PgTable; columns?: string[] }[] = [
    { table: digestRuns },
    { table: digestDeliveries },
    { table: widgetDailyLimitEvents },
    { table: kbCanaryQuestions, columns: ['drift_reported_run_id'] },
    { table: widgetLeads, columns: ['digest_run_id'] },
  ]

  const expected = [
    'digest_runs.org_id -> orgs ON DELETE CASCADE',
    'digest_deliveries.run_id -> digest_runs ON DELETE CASCADE',
    'digest_deliveries.user_id -> users ON DELETE CASCADE',
    'widget_daily_limit_events.org_id -> orgs ON DELETE CASCADE',
    'kb_canary_questions.drift_reported_run_id -> digest_runs ON DELETE SET NULL',
    'widget_leads.digest_run_id -> digest_runs ON DELETE SET NULL',
  ]

  const fromSchema = cases.flatMap(({ table, columns }) => {
    const config = getTableConfig(table)
    return config.foreignKeys
      .map((fk) => ({ ref: fk.reference(), action: fk.onDelete ?? 'no action' }))
      .filter(({ ref }) => !columns || ref.columns.some((c) => columns.includes(c.name)))
      .map(
        ({ ref, action }) =>
          `${config.name}.${ref.columns[0].name} -> ${getTableName(ref.foreignTable)} ON DELETE ${action.toUpperCase()}`
      )
  })

  it('declares in schema.ts exactly the foreign keys and delete actions the daily email relies on', () => {
    expect(fromSchema.sort()).toEqual([...expected].sort())
  })

  it.each(expected)('creates %s in the migration', (fk) => {
    const [, table, column, target, action] = fk.match(/^(\w+)\.(\w+) -> (\w+) ON DELETE (.+)$/)!
    const sameTable = table === 'kb_canary_questions' || table === 'widget_leads'
    const clause = `${column} INTEGER${sameTable ? '' : ' NOT NULL'} REFERENCES ${target}(id) ON DELETE ${action}`
    expect(runsSql).toContain(clause)
  })
})

describe('the bot calls the daily email route, not the old lead email route', () => {
  const bot = read('bot/index.ts')

  it('posts to /api/digest/run and never to the removed lead notification route', () => {
    expect(bot).toContain('/api/digest/run')
    expect(bot).not.toContain('lead-notifications')
    expect(bot).not.toContain('startWidgetLeadSweep')
  })

  it('has removed the lead notification route and its module, so nothing can call them', () => {
    expect(fs.existsSync(path.join(root, 'app/api/widget/lead-notifications'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'lib/widget/lead-notifications.ts'))).toBe(false)
  })

  it('has the route the bot calls, and lets the bot reach it without a session', () => {
    expect(fs.existsSync(path.join(root, 'app/api/digest/run/route.ts'))).toBe(true)
    expect(read('auth.ts')).toContain("'/api/digest/run'")
  })

  it('reads no environment variable beyond the two every compose bot service already gets', () => {
    const start = bot.indexOf('function startDailyDigestSchedule')
    expect(start).toBeGreaterThan(-1)
    const end = bot.indexOf('\n}\n', start)
    const body = bot.slice(start, end)
    const vars = [...body.matchAll(/process\.env\.([A-Z0-9_]+)/g)].map((m) => m[1])
    expect([...new Set(vars)].sort()).toEqual(['BOT_SECRET', 'BOT_TARGET_URL'])
    const schedule = read('bot/daily-digest-schedule.ts')
    expect(schedule).not.toMatch(/process\.env/)
  })
})

describe('the bundled bot', () => {
  it('includes the daily email schedule and not the removed lead sweep', async () => {
    // Same entry and options as `pnpm bot:build`, without writing the bundle.
    const result = await build({
      entryPoints: [path.join(root, 'bot/index.ts')],
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'cjs',
      write: false,
      metafile: true,
      logLevel: 'silent',
      outfile: 'dist/bot.cjs',
      absWorkingDir: root,
    })
    const inputs = Object.keys(result.metafile.inputs)
    expect(inputs).toContain('bot/daily-digest-schedule.ts')
    expect(inputs).toContain('lib/digest/schedule.ts')
    expect(inputs.filter((i) => i.includes('lead-notifications'))).toEqual([])
  }, 60_000)

  it('is built from the entry this test bundles', () => {
    const pkg = JSON.parse(read('package.json')) as { scripts: Record<string, string> }
    expect(pkg.scripts['bot:build']).toMatch(/^esbuild bot\/index\.ts --bundle --platform=node /)
  })
})
