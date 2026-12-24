import postgres from 'postgres'

/**
 * A database made for one test file. Files that need an extension (pgvector,
 * pg_trgm) must see its types through the `public` schema, and extensions are
 * shared by the whole database. Running such a file in a database of its own
 * means nothing it creates or drops can touch another file's objects, or the
 * tables of a local database the connection string points at.
 */
export interface OwnDatabase {
  /** Connection string for the new database. */
  url: string
  /** Drops the database, ending every connection to it first. */
  drop: () => Promise<void>
}

// Postgres cuts a longer name down to 63 bytes without an error, so the
// database it creates and the one the returned URL names would differ.
export const MAX_DATABASE_NAME_BYTES = 63

export async function createOwnDatabase(adminUrl: string, name: string): Promise<OwnDatabase> {
  if (!/^[a-z][a-z0-9_]*$/.test(name)) throw new Error(`unsafe database name: ${name}`)
  if (Buffer.byteLength(name, 'utf8') > MAX_DATABASE_NAME_BYTES) {
    throw new Error(`database name is longer than ${MAX_DATABASE_NAME_BYTES} bytes: ${name}`)
  }
  const target = new URL(adminUrl)
  target.pathname = `/${name}`
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} })
  try {
    await admin.unsafe(`CREATE DATABASE "${name}"`)
  } catch (err) {
    await admin.end()
    throw err
  }
  return {
    url: target.toString(),
    drop: async () => {
      try {
        await admin.unsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`)
      } finally {
        await admin.end()
      }
    },
  }
}
