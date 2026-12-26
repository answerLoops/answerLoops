import { createHmac, randomInt, randomUUID } from 'node:crypto'
import { expect, test as base, type APIRequestContext } from '@playwright/test'
import { encode } from 'next-auth/jwt'
import postgres from 'postgres'
import { hardPurgeOrg } from '../lib/db/queries/orgs'

const OWNER = 'answerLoops'
const REPO = 'answerLoops'
const ISSUE_NUMBER = 716
const PULL_NUMBER = 944
const COMMENT_ID = 8100385204
const ISSUE_TITLE = 'Replace the term "deflection" with "replies" in the dashboard and docs'
const ISSUE_BODY = 'The dashboard and docs use the word "deflection" ("Automatic Deflections", "deflection rate", the Edit deflections button).'
const PULL_TITLE = 'fix: replace deflection wording with replies in dashboard and docs'
const COMMENT = 'Any time @NathanTarbert ! Thank you for guiding me through all of this'
const REPO_URL = `https://github.com/${OWNER}/${REPO}`
const ISSUE_URL = `${REPO_URL}/issues/${ISSUE_NUMBER}`
const PULL_URL = `${REPO_URL}/pull/${PULL_NUMBER}`
const COMMENT_URL = `${PULL_URL}#issuecomment-${COMMENT_ID}`

async function deliverWebhook(request: APIRequestContext, event: string, payload: object) {
  const secret = process.env.E2E_GITHUB_WEBHOOK_SECRET
  if (!secret) throw new Error('Playwright did not generate a GitHub test signing secret')

  const body = JSON.stringify({
    repository: { name: REPO, owner: { login: OWNER }, default_branch: 'main' },
    installation: { id: 716 },
    ...payload,
  })
  const signature = createHmac('sha256', secret).update(body).digest('hex')
  const response = await request.post('/api/github/webhook', {
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': randomUUID(),
      'x-hub-signature-256': `sha256=${signature}`,
    },
    data: body,
  })
  expect(response.ok(), `${event}: ${response.status()}`).toBe(true)
}

const test = base.extend<{ trackedIssue: { db: postgres.Sql; orgId: number; ticketId: number } }>({
  trackedIssue: async ({ context, baseURL }, runFixture) => {
    const db = postgres(process.env.DATABASE_URL!, { max: 1 })
    const orgId = randomInt(1_000_000_000, 2_000_000_000)
    const userId = randomInt(1_000_000_000, 2_000_000_000)
    const slug = `github-linked-pr-${randomUUID()}`
    const email = `${slug}@example.test`
    let fixture: { orgId: number; userId: number; ticketId: number } | undefined

    try {
      fixture = await db.begin(async (tx) => {
        await tx`INSERT INTO orgs (id, name, slug, onboarded_at, next_ticket_number)
          VALUES (${orgId}, 'GitHub Activity Test', ${slug}, now(), 2)`
        await tx`INSERT INTO users (id, email, name, provider, terms_accepted_at, terms_version)
          VALUES (${userId}, ${email}, 'GitHub Activity Tester', 'test', now(), 'e2e')`
        await tx`INSERT INTO memberships (user_id, org_id, role) VALUES (${userId}, ${orgId}, 'owner')`
        await tx`
          INSERT INTO github_repos (org_id, installation_id, owner, repo, monitored_events)
          VALUES (${orgId}, 716, ${OWNER}, ${REPO}, 'both')`

        // The original issue is already tracked when the linked PR enters the conversation.
        const [{ id: ticketId }] = await tx<{ id: number }[]>`
          INSERT INTO tickets (org_id, org_ticket_number, source_platform, source_message_id,
                               source_channel_id, content, ai_summary, ai_draft_status)
          VALUES (${orgId}, 1, 'github', ${`github-issue-${OWNER}-${REPO}-${ISSUE_NUMBER}`},
                  ${`${OWNER}/${REPO}`}, ${`${ISSUE_TITLE}\n\n${ISSUE_BODY}`}, ${ISSUE_TITLE}, 'needs_human')
          RETURNING id`

        return { orgId, userId, ticketId }
      })

      const name = 'authjs.session-token'
      const value = await encode({
        secret: process.env.AUTH_SECRET!,
        salt: name,
        token: {
          sub: String(fixture.userId),
          userId: String(fixture.userId),
          orgId: fixture.orgId,
          name: 'GitHub Activity Tester',
          email,
        },
      })
      await context.addCookies([{ name, value, url: baseURL!, httpOnly: true }])
      await runFixture({ db, orgId: fixture.orgId, ticketId: fixture.ticketId })
    } finally {
      try {
        if (fixture) {
          await hardPurgeOrg(fixture.orgId)
          await db`DELETE FROM users WHERE id = ${fixture.userId} AND email = ${email}`
        }
      } finally {
        await db.end()
      }
    }
  },
})

test.use({ storageState: { cookies: [], origins: [] } })

test('GitHub issue #716 keeps the linked PR #944 and Amin’s reply on one ticket at 375px', async ({
  page, request, trackedIssue,
}) => {
  const { db, orgId, ticketId } = trackedIssue
  const contributor = { id: 26092352, login: 'aminamos', type: 'User' }
  await deliverWebhook(request, 'pull_request', {
    action: 'opened',
    number: PULL_NUMBER,
    pull_request: {
      number: PULL_NUMBER,
      title: PULL_TITLE,
      body: `Fixes #${ISSUE_NUMBER}`,
      state: 'open',
      merged: false,
      html_url: PULL_URL,
      created_at: '2026-12-23T12:33:39Z',
      updated_at: '2026-12-23T12:33:39Z',
      user: contributor,
    },
  })

  const payload = {
    action: 'created',
    issue: {
      number: PULL_NUMBER,
      title: PULL_TITLE,
      body: `Fixes #${ISSUE_NUMBER}`,
      state: 'open',
      html_url: PULL_URL,
      pull_request: { html_url: PULL_URL },
    },
    comment: {
      id: COMMENT_ID,
      body: COMMENT,
      html_url: COMMENT_URL,
      author_association: 'CONTRIBUTOR',
      created_at: '2026-12-26T18:37:01Z',
      updated_at: '2026-12-26T18:37:28Z',
      user: contributor,
    },
  }
  await deliverWebhook(request, 'issue_comment', payload)
  await deliverWebhook(request, 'issue_comment', payload)

  const tickets = await db`SELECT id FROM tickets WHERE org_id = ${orgId}`
  expect(tickets).toEqual([{ id: ticketId }])
  const replies = await db`
    SELECT staff_name, author_role FROM ticket_replies
    WHERE ticket_id = ${ticketId} AND content = ${COMMENT}`
  expect(replies).toEqual([{ staff_name: 'aminamos', author_role: 'customer' }])

  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto('/dashboard')

  const newReplies = page.getByRole('region', { name: 'New replies' })
  await newReplies.getByRole('button', { name: 'New replies, 1 ticket with new customer replies' }).click()
  const ticketPreview = newReplies.getByRole('link').filter({ hasText: ISSUE_TITLE })
  await expect(ticketPreview).toContainText('aminamos')
  await expect(ticketPreview).toContainText(COMMENT)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)

  await ticketPreview.click()
  await expect(page).toHaveURL(/\/tickets\/1$/)
  await expect(page.getByRole('link', { name: 'Issue answerLoops/answerLoops#716' })).toHaveAttribute('href', ISSUE_URL)
  await expect(page.getByText(ISSUE_BODY, { exact: true })).toBeVisible()
  const linkedPullRequests = page.getByRole('region', { name: 'Linked pull requests' })
  await expect(linkedPullRequests.getByRole('link', { name: /^Pull request #944/i })).toHaveAttribute('href', PULL_URL)

  const conversation = page.getByRole('region', { name: 'Conversation' })
  const contributorReply = conversation.getByRole('listitem').filter({ hasText: 'aminamos' })
  await expect(contributorReply).toHaveCount(1)
  await expect(contributorReply).toContainText(COMMENT)
  await expect(contributorReply.getByRole('link', { name: /View on GitHub/i })).toHaveAttribute('href', COMMENT_URL)
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
})
