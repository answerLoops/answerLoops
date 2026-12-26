import { check, index, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import { githubRepos, tickets } from './schema'

export const githubTicketPullRequests = pgTable('github_ticket_pull_requests', {
  ticketId: integer('ticket_id').notNull().references(() => tickets.id, { onDelete: 'cascade' }),
  githubRepoId: integer('github_repo_id').notNull().references(() => githubRepos.id, { onDelete: 'cascade' }),
  pullNumber: integer('pull_number').notNull(),
  title: text('title').notNull(),
  state: text('state').$type<'open' | 'closed' | 'merged'>().notNull(),
  relationship: text('relationship').$type<'mentions' | 'fixes'>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull(),
}, (t) => [
  primaryKey({ columns: [t.ticketId, t.githubRepoId, t.pullNumber] }),
  index('idx_github_ticket_pull_requests_repo_pull').on(t.githubRepoId, t.pullNumber),
  check('github_ticket_pull_requests_positive_number', sql`${t.pullNumber} > 0`),
  check('github_ticket_pull_requests_valid_state', sql`${t.state} IN ('open', 'closed', 'merged')`),
  check('github_ticket_pull_requests_valid_relationship', sql`${t.relationship} IN ('mentions', 'fixes')`),
])
