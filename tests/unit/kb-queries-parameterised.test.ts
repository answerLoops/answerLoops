import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'

const ROOT = process.cwd()

function files(dir: string, keep: (name: string) => boolean): string[] {
  return fs.readdirSync(path.join(ROOT, dir)).filter(keep).map((name) => path.join(dir, name))
}

describe('knowledge base queries are parameterised', () => {
  const targets = [
    ...files('lib/db/queries', (name) => /^kb.*\.ts$/.test(name)),
    ...files('lib/ingest/site', (name) => name.endsWith('.ts')),
  ]

  it('covers the query and site import files', () => {
    expect(targets.length).toBeGreaterThan(10)
    expect(targets).toContain(path.join('lib/ingest/site', 'run-slice.ts'))
  })

  it.each(targets)('%s builds no query from raw text', (file) => {
    expect(fs.readFileSync(path.join(ROOT, file), 'utf-8')).not.toContain('sql.raw(')
  })
})
