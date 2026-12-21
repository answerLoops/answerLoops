import { closeDb } from '../lib/db/drizzle'
import { runMigrations } from '../lib/db/migrate'

async function main() {
  try {
    await runMigrations()
  } finally {
    await closeDb()
  }
}

main().catch((error: unknown) => {
  console.error('[migrate] Database upgrade failed', error)
  process.exitCode = 1
})
