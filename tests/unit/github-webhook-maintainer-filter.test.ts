import { describe, it, expect } from 'vitest'
import fs from 'fs'
import path from 'path'
import { isGithubMaintainer } from '@/lib/github/pull-request-activity'

// Maintainer posts on GitHub can provide context for a conversation without
// entering the support queue as a new request.

const ROOT = process.cwd()

function read(relPath: string): string {
  const absPath = path.join(ROOT, relPath)
  expect(fs.existsSync(absPath), `File not found: ${relPath}`).toBe(true)
  return fs.readFileSync(absPath, 'utf-8')
}

describe('app/api/github/webhook/route.ts — maintainer-authored content is never ticketed', () => {
  const src = read('app/api/github/webhook/route.ts')

  it.each(['OWNER', 'MEMBER', 'COLLABORATOR'])('treats %s as a maintainer', (association) => {
    expect(isGithubMaintainer(association)).toBe(true)
  })

  it.each(['CONTRIBUTOR', 'FIRST_TIME_CONTRIBUTOR', 'NONE', undefined])(
    'keeps %s eligible as an external contributor',
    (association) => expect(isGithubMaintainer(association)).toBe(false),
  )

  it('uses the shared maintainer check in all four ticket-ingest branches', () => {
    expect(src.match(/isGithubMaintainer\(/g)).toHaveLength(4)
  })

  it('bails out before calling handleTicket for each branch, not after, and after the bot check', () => {
    for (const branchStart of [
      "if (event === 'issues' && (action === 'opened' || action === 'reopened')) {",
      "} else if (event === 'issue_comment' && action === 'created') {",
      "} else if (event === 'discussion' && action === 'created') {",
      "} else if (event === 'discussion_comment' && action === 'created') {",
    ]) {
      const branchIdx = src.indexOf(branchStart)
      expect(branchIdx, `branch not found: ${branchStart}`).toBeGreaterThan(-1)
      const botCheckIdx = src.indexOf(".user.type === 'Bot'", branchIdx)
      const maintainerCheckIdx = src.indexOf('isGithubMaintainer(', branchIdx)
      const handleTicketIdx = src.indexOf('await handleTicket(', branchIdx)
      expect(maintainerCheckIdx, `no maintainer check in branch: ${branchStart}`).toBeGreaterThan(botCheckIdx)
      expect(maintainerCheckIdx).toBeLessThan(handleTicketIdx)
    }
  })

  it('the maintainer check returns ok without processing, matching the existing early-return pattern', () => {
    const idx = src.indexOf('if (isGithubMaintainer(issue.author_association)) return NextResponse.json({ ok: true })')
    expect(idx).toBeGreaterThan(-1)
  })
})
