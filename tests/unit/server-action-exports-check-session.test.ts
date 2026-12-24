import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * Every function exported from a 'use server' module can be called from the
 * browser as a server action, whether or not any client component uses it.
 * So each one must check the session itself, directly or through a helper in
 * the same file. A plain helper that other server code calls belongs in a
 * module without 'use server'.
 */

const ROOT = process.cwd()
const ACTIONS_DIR = path.join(ROOT, 'lib/actions')

// Reviewed exports that are meant to run before or without a workspace session.
const NO_SESSION_NEEDED = new Set([
  'auth.ts:loginWithProvider',
  'auth.ts:logout',
  'auth.ts:logoutAndReturnTo',
  'auth.ts:logoutAfterIdle',
  // Backing out of a pending sign-up only signs out.
  'terms.ts:cancelSignup',
  'integrations.ts:getCurrentDeploymentMode',
])

const SESSION_CHECK = /\brequireOrgAccess\(|\bawait auth\(\)/

interface FunctionBlock {
  name: string
  exported: boolean
  body: string
}

/** Splits a module into its top-level function declarations. */
function functionBlocks(src: string): FunctionBlock[] {
  const starts = [...src.matchAll(/^(export )?(?:async )?function (\w+)/gm)]
  return starts.map((m, i) => ({
    name: m[2],
    exported: Boolean(m[1]),
    body: src.slice(m.index!, i + 1 < starts.length ? starts[i + 1].index! : src.length),
  }))
}

/** Names of functions in the file that check the session, directly or through each other. */
function sessionCheckingFunctions(blocks: FunctionBlock[]): Set<string> {
  const checking = new Set(blocks.filter((b) => SESSION_CHECK.test(b.body)).map((b) => b.name))
  let grew = true
  while (grew) {
    grew = false
    for (const b of blocks) {
      if (checking.has(b.name)) continue
      if ([...checking].some((name) => new RegExp(`\\b${name}\\(`).test(b.body))) {
        checking.add(b.name)
        grew = true
      }
    }
  }
  return checking
}

const serverActionFiles = fs
  .readdirSync(ACTIONS_DIR)
  .filter((f) => f.endsWith('.ts'))
  .filter((f) => /^\s*['"]use server['"]/m.test(fs.readFileSync(path.join(ACTIONS_DIR, f), 'utf-8')))

describe('server action modules', () => {
  it('finds the server action modules', () => {
    expect(serverActionFiles.length).toBeGreaterThan(10)
    expect(serverActionFiles).toContain('integrations.ts')
  })

  it.each(serverActionFiles)('%s: every exported function checks the session', (file) => {
    const blocks = functionBlocks(fs.readFileSync(path.join(ACTIONS_DIR, file), 'utf-8'))
    const checking = sessionCheckingFunctions(blocks)
    const unchecked = blocks
      .filter((b) => b.exported && !checking.has(b.name) && !NO_SESSION_NEEDED.has(`${file}:${b.name}`))
      .map((b) => b.name)
    expect(unchecked, `exported from a 'use server' module without a session check`).toEqual([])
  })

  it('keeps the allowlist free of names that no longer exist', () => {
    for (const entry of NO_SESSION_NEEDED) {
      const [file, name] = entry.split(':')
      const src = fs.readFileSync(path.join(ACTIONS_DIR, file), 'utf-8')
      expect(src, entry).toMatch(new RegExp(`export async function ${name}\\(`))
    }
  })

  it('keeps the Slack channel-join helper out of server action modules', () => {
    const helper = fs.readFileSync(path.join(ROOT, 'lib/slack/join-channels.ts'), 'utf-8')
    expect(helper).not.toMatch(/['"]use server['"]/)
    for (const file of serverActionFiles) {
      const src = fs.readFileSync(path.join(ACTIONS_DIR, file), 'utf-8')
      expect(src, file).not.toMatch(/export (async )?function joinSlackChannels\b/)
    }
  })
})
