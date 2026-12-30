import {
  bigserial,
  pgTable,
  serial,
  integer,
  bigint,
  smallint,
  text,
  doublePrecision,
  primaryKey,
  foreignKey,
  check,
  uniqueIndex,
  index,
  jsonb,
  boolean,
  timestamp,
  date,
  vector,
  uuid,
  unique,
  customType,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core'
import { sql } from 'drizzle-orm'
import type { RepoSyncResult } from '../../types'

const now = sql`now()`

// Raw bytes, read and written as a Node Buffer.
const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType() {
    return 'bytea'
  },
})

export const orgs = pgTable('orgs', {
  id: serial('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').unique(),
  onboardedAt: text('onboarded_at'),
  widgetToken: text('widget_token').unique(),
  widgetTokenExpiresAt: text('widget_token_expires_at'),
  // Stable public identifier the embed snippet can carry instead of the token,
  // so rotating the token does not break live embeds. NULL until an owner picks
  // one. Shape is enforced by lib/widget/slug.ts at every write; uniqueness by
  // the partial unique index in migration 0073 (NULLs are not compared).
  widgetSlug: text('widget_slug'),
  // Newline-separated hostnames the widget may be embedded on. NULL or empty
  // means unrestricted, which is the pre-existing behaviour and stays the
  // default so adding this column cannot break a live embed.
  widgetAllowedOrigins: text('widget_allowed_origins'),
  // When the widget asks a visitor for an email: 'off' never asks, 'up-front'
  // gates the whole conversation behind it (the old, hardcoded behaviour),
  // 'on-failure' answers first and only asks once an answer actually fails.
  // Validated against WIDGET_LEAD_CAPTURE_MODES in lib/widget/lead-capture.ts
  // at every write — there is no DB-level CHECK constraint for this in this
  // schema (see the other text-enum columns here), so the app layer is the
  // only thing keeping this column honest. See GitHub issue #11.
  //
  // Defaults to 'up-front' here deliberately — not 'on-failure', the product
  // default for a brand-new workspace (DEFAULT_WIDGET_LEAD_CAPTURE_MODE in
  // lib/widget/lead-capture.ts, set explicitly at org creation in auth.ts).
  // Every workspace that existed before this column shipped gets this DB
  // default, so it must match what they already had (the old hardcoded gate)
  // rather than silently switching their widget's behaviour.
  widgetLeadCaptureMode: text('widget_lead_capture_mode').notNull().default('up-front'),
  // What the widget may answer from: 'general' (knowledge base, then general
  // knowledge) or 'knowledge-base-only'. Validated against WIDGET_ANSWER_SCOPES
  // in lib/widget/answer-scope.ts at every write; like the other text-enum
  // columns here there is no DB-level CHECK, so the app layer keeps it honest.
  // Defaults to 'general' so an existing workspace's widget does not change.
  widgetAnswerScope: text('widget_answer_scope').notNull().default('general'),
  // The owner's optional note on tone and next steps, added to the widget's
  // instructions. NULL means none. Cleaned and length-limited by
  // normalizeWidgetGuidance before it is stored.
  widgetGuidance: text('widget_guidance'),
  // The owner's own daily limit on widget answers (migration 0090). NULL means
  // the instance's ceiling applies. Validated by normalizeDailyLimit on write
  // and clamped to the ceiling on read (lib/widget/usage-limits.ts).
  widgetDailyAnswerLimit: integer('widget_daily_answer_limit'),
  // How a Pro or above workspace customises its widget (migration 0078): the
  // chat header title, the welcome message and a brand color. NULL means the
  // answerLoops default. Cleaned and validated by lib/widget/appearance.ts at
  // every write and again at every read.
  widgetTitle: text('widget_title'),
  widgetWelcome: text('widget_welcome'),
  widgetBrandColor: text('widget_brand_color'),
  // Up to four short questions shown as tappable buttons when the chat opens
  // (migration 0079), one per line. NULL means none.
  widgetStarterQuestions: text('widget_starter_questions'),
  // Whether those buttons are shown. NULL and true mean shown; only an explicit
  // false hides them, so an owner can switch them off and keep the questions.
  widgetStarterEnabled: boolean('widget_starter_enabled'),
  // Whether the assistant may suggest follow-up questions after an answer
  // (migration 0081). NULL and true mean on; only an explicit false turns it off.
  widgetFollowUpsEnabled: boolean('widget_follow_ups_enabled'),
  // Whether each widget reply shows links to the knowledge-base pages it drew
  // on (migration 0092). Off by default: NULL and false mean off; only an
  // explicit true turns it on.
  widgetSourceLinksEnabled: boolean('widget_source_links_enabled'),
  // The chat window's size (migration 0094): NULL means small (the default);
  // only 'medium' and 'large' are stored.
  widgetWindowSize: text('widget_window_size'),
  // Which bottom corner the bubble sits in (migration 0099): NULL means right
  // (the default); only 'left' is stored.
  widgetBubbleSide: text('widget_bubble_side'),
  // When this workspace was last sent the per-lead email (migration 0080).
  // Nothing writes it since the daily email took over lead reporting; kept so
  // the column and the schema agree.
  widgetLeadsEmailedAt: timestamp('widget_leads_emailed_at', { withTimezone: true }),
  roiMinutesPerTicket: integer('roi_minutes_per_ticket'),
  roiStaffHourlyRate: integer('roi_staff_hourly_rate'),
  // Set the moment an owner confirms account deletion. NULL means active.
  // Access is revoked immediately (see requireOrgAccess), but the row and
  // all its dependent data survive until a background sweep hard-purges it
  // ORG_PURGE_GRACE_DAYS after this timestamp — long enough for an owner to
  // restore an accidental deletion, short enough to actually honor the
  // deletion rather than leaving it soft-deleted forever.
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  // Per-org ticket numbering counter. tickets.id is a global serial shared
  // across every org (correct for FKs, wrong to show a customer — org 12's
  // 3rd-ever ticket showing as "#847" leaks how many tickets every other
  // org on the platform has created). Assigning via
  // `UPDATE orgs SET next_ticket_number = next_ticket_number + 1 ... RETURNING`
  // is race-safe on its own — Postgres row-level locking serializes
  // concurrent updates to the same org row — so no separate advisory lock
  // is needed the way billing's deflection counters require. See
  // getNextOrgTicketNumber in lib/db/queries/tickets.ts.
  nextTicketNumber: integer('next_ticket_number').notNull().default(1),
  // Included platform AI usage spent during the trial, in micro-dollars, for
  // the whole trial. Incremented atomically per call by recordSpend in
  // lib/billing/platform-ai-budget.ts. Paid-plan spend lives in
  // platformAiUsage, per month.
  trialChatSpendMicros: bigint('trial_chat_spend_micros', { mode: 'number' }).notNull().default(0),
  trialEmbeddingSpendMicros: bigint('trial_embedding_spend_micros', { mode: 'number' }).notNull().default(0),
  // The embedding model this workspace's stored vectors belong to. Queries
  // and writes use it until the re-embed job moves everything to the target
  // model and switches it; see lib/ai/embedding-pin.ts. Null until the first
  // vector is written.
  embeddingModelInUse: text('embedding_model_in_use'),
  // Re-embed job bookkeeping (lib/kb/embedding-migration.ts): a lease held
  // while a pass runs, when it last ran, and how many passes in a row failed
  // (failing workspaces back off exponentially).
  embeddingMigrationLeaseUntil: timestamp('embedding_migration_lease_until', { withTimezone: true }),
  embeddingMigrationAttemptedAt: timestamp('embedding_migration_attempted_at', { withTimezone: true }),
  embeddingMigrationFailures: integer('embedding_migration_failures').notNull().default(0),
  // Re-title pass bookkeeping (lib/kb/retitle-imports.ts), the same shape as
  // the re-embed job's above.
  kbRetitleLeaseUntil: timestamp('kb_retitle_lease_until', { withTimezone: true }),
  kbRetitleAttemptedAt: timestamp('kb_retitle_attempted_at', { withTimezone: true }),
  kbRetitleFailures: integer('kb_retitle_failures').notNull().default(0),
  // The owner's choice to hold every automatic reply for review while any
  // canary question is failing (migration 0103). Off unless switched on.
  canaryHoldsAutoReplies: boolean('canary_holds_auto_replies').notNull().default(false),
  // Daily email days (migration 0104): 'every_day', or 'weekdays' for Monday
  // to Friday in New York time (CHECK in the migration). The send time is
  // fixed at 08:45 New York time; see lib/digest/schedule.ts.
  digestDays: text('digest_days').notNull().default('every_day'),
  // When the workspace's daily email starts counting; nothing before it is
  // reported. The migration time for existing workspaces, the creation time
  // for new ones.
  digestSince: timestamp('digest_since', { withTimezone: true }).notNull().default(now),
  // Pro overage spend controls (migration 0109), set by the owner on Billing.
  // overageBudgetCents: null = no budget. overageStopAtBudget pauses automated
  // answers once the month's overage would cost more than the budget; the
  // migration requires a budget when it is on.
  overageBudgetCents: integer('overage_budget_cents'),
  overageStopAtBudget: boolean('overage_stop_at_budget').notNull().default(false),
  // Staff-set allowance for automated replies during the trial; null = the
  // deployment's configured allowance. See lib/billing/overage.ts.
  trialReplyAllowance: integer('trial_reply_allowance'),
  createdAt: text('created_at').notNull().default(now),
})

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  email: text('email').unique(),
  name: text('name'),
  image: text('image'),
  provider: text('provider'),
  // The sign-in provider's own stable id for this person (Google's `sub`).
  // Unlike the email it never changes, and it is what the trial ledger keys on.
  providerAccountId: text('provider_account_id'),
  // Acceptance of the terms of service, and which version of them. Null for
  // accounts created before consent was recorded.
  termsAcceptedAt: timestamp('terms_accepted_at', { withTimezone: true }),
  termsVersion: text('terms_version'),
  // Explicit, separate consent to product updates. Never defaults to true.
  marketingOptIn: boolean('marketing_opt_in').notNull().default(false),
  marketingOptInAt: timestamp('marketing_opt_in_at', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: text('created_at').notNull().default(now),
}, (t) => [
  uniqueIndex('users_provider_provider_account_id_unique')
    .on(t.provider, t.providerAccountId)
    .where(sql`provider IS NOT NULL AND provider_account_id IS NOT NULL`),
])

// One row per person who has ever started a trial. Not cascaded from orgs or
// users on purpose: deleting a workspace or an account must not hand the same
// person another trial. Both keys are UNIQUE, so the database refuses a second
// claim whichever path asks for it. See lib/billing/trial.ts.
export const trialClaims = pgTable('trial_claims', {
  id: serial('id').primaryKey(),
  // SHA-256 of the normalized email, never the address itself.
  identityKey: text('identity_key').notNull().unique('uq_trial_claims_identity_key'),
  providerSubject: text('provider_subject').unique('uq_trial_claims_provider_subject'),
  userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  orgId: integer('org_id').references(() => orgs.id, { onDelete: 'set null' }),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().default(now),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
})

// Each user has at most one membership per org: the unique index is what makes
// joining an org idempotent (see addMember) and lets removal key on
// (user_id, org_id). Its leading column also serves lookups by user_id.
// See drizzle/0096_membership_uniqueness.sql.
export const memberships = pgTable(
  'memberships',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id').notNull().references(() => users.id),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    role: text('role').notNull().default('owner'),
    // An admin added this member to the daily email (migration 0104). Owners
    // and admins get it without this.
    digestApproved: boolean('digest_approved').notNull().default(false),
    // This person turned the daily email off for this workspace. Wins over
    // their role and over digestApproved.
    digestOptedOut: boolean('digest_opted_out').notNull().default(false),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('memberships_user_org_unique').on(t.userId, t.orgId),
    index('idx_memberships_org_id').on(t.orgId),
  ]
)

// org_id NULL rows are the global defaults; a row with an org_id is that
// workspace's own target for the priority and takes precedence.
export const slaConfigs = pgTable(
  'sla_configs',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').references(() => orgs.id, { onDelete: 'cascade' }),
    priority: text('priority').notNull(),
    responseHours: integer('response_hours').notNull(),
    resolveHours: integer('resolve_hours').notNull(),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('sla_configs_org_priority_unique').on(t.orgId, t.priority).where(sql`org_id IS NOT NULL`),
    uniqueIndex('sla_configs_default_priority_unique').on(t.priority).where(sql`org_id IS NULL`),
  ]
)

export const tickets = pgTable(
  'tickets',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().default(1).references(() => orgs.id),
    // The number actually shown to users ("#3"), unique per org — id above
    // is a global serial shared by every org and must never be displayed.
    // Assigned atomically from orgs.nextTicketNumber at creation time; see
    // getNextOrgTicketNumber / createTicket in lib/db/queries/tickets.ts.
    orgTicketNumber: integer('org_ticket_number').notNull(),
    // source_* columns are generic across every ingest platform (Discord,
    // Slack, Telegram, Email, GitHub) — named discord_* until August 2026
    // from when Discord was the only channel; a Slack thread_ts, a Telegram
    // reply-to id, etc. all live in source_thread_id the same way a Discord
    // one does. discord_guild_id and discord_deleted_at are genuinely
    // Discord-specific (guilds are a Discord concept; the deleted-at
    // tracking has no equivalent on other platforms) and stay as-is.
    sourceMessageId: text('source_message_id'),
    discordGuildId: text('discord_guild_id'),
    sourceChannelId: text('source_channel_id'),
    sourceThreadId: text('source_thread_id'),
    sourceAuthorId: text('source_author_id'),
    sourceAuthorName: text('source_author_name'),
    discordDeletedAt: text('discord_deleted_at'),
    // Precomputed deep link back to the original message, for platforms
    // where a working URL can't be derived from stored IDs alone at render
    // time (Slack needs the workspace's chat.getPermalink API response,
    // resolved once at ingest time while the bot token is in hand — unlike
    // Discord/Telegram/GitHub, which construct their link from
    // discordGuildId/sourceChannelId/sourceMessageId directly).
    sourceUrl: text('source_url'),
    sourcePlatform: text('source_platform').notNull().default('discord'),
    content: text('content').notNull(),
    category: text('category'),
    severityScore: doublePrecision('severity_score'),
    aiSummary: text('ai_summary'),
    aiSuggestedPriority: text('ai_suggested_priority'),
    aiDraft: text('ai_draft'),
    aiDraftStatus: text('ai_draft_status').notNull().default('pending'),
    // Why a ticket was routed to a person with no draft (see AIDraftSkipReason
    // in types/index.ts). Null on tickets that have a draft, on tickets that
    // predate the column, and whenever the status moves off needs_human.
    aiDraftSkipReason: text('ai_draft_skip_reason'),
    aiDraftPostedAt: text('ai_draft_posted_at'),
    // Set while the status is 'sending', null otherwise. Also identifies the
    // send attempt; see claimAIDraftTransition in lib/db/queries/tickets.ts.
    aiDraftSendingStartedAt: timestamp('ai_draft_sending_started_at', { withTimezone: true }),
    // How many times the stuck-ticket sweep has retried this ticket's draft
    // (the ingest-time run is not counted), and when it last claimed it.
    // Retries stop at MAX_AI_DRAFT_RETRIES (lib/db/queries/tickets.ts), each
    // one waiting longer than the last; see drizzle/0097_ai_draft_retry_limit.sql.
    aiDraftAttempts: integer('ai_draft_attempts').notNull().default(0),
    aiDraftLastAttemptAt: timestamp('ai_draft_last_attempt_at', { withTimezone: true }),
    // When the new-ticket notification, push and email went out. Set once by
    // a conditional update, so a retried draft never announces the ticket again.
    newTicketNotifiedAt: timestamp('new_ticket_notified_at', { withTimezone: true }),
    priority: text('priority').notNull().default('medium'),
    status: text('status').notNull().default('open'),
    resolutionNotes: text('resolution_notes'),
    slaResponseDeadline: text('sla_response_deadline'),
    slaResolveDeadline: text('sla_resolve_deadline'),
    slaResponseMet: integer('sla_response_met'),
    slaResolveMet: integer('sla_resolve_met'),
    firstResponseAt: text('first_response_at'),
    resolvedAt: text('resolved_at'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
    // When anything last happened on the conversation (a customer, staff or
    // answerLoops message), when the customer last wrote, and when the team
    // last opened the ticket. Activity is unseen while the customer's last
    // message is newer than the team's last look. Written from the app in
    // millisecond precision so a keyset cursor on last_activity_at is exact.
    lastActivityAt: timestamp('last_activity_at', { withTimezone: true }).notNull().default(sql`date_trunc('milliseconds', now())`),
    lastCustomerReplyAt: timestamp('last_customer_reply_at', { withTimezone: true }),
    lastCustomerReplyXid: text('last_customer_reply_xid'),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }),
  },
  (t) => [
    index('idx_tickets_status').on(t.status),
    index('idx_tickets_priority').on(t.priority),
    index('idx_tickets_category').on(t.category),
    index('idx_tickets_ai_draft').on(t.aiDraftStatus),
    index('idx_tickets_org').on(t.orgId),
    uniqueIndex('tickets_org_ticket_number_unique').on(t.orgId, t.orgTicketNumber),
    // Message ids are unique within one org's tickets, not across the platform:
    // two workspaces can legitimately see the same platform-issued id.
    uniqueIndex('tickets_org_source_message_unique').on(t.orgId, t.sourceMessageId),
  ]
)

export const ticketReplies = pgTable('ticket_replies', {
  id: serial('id').primaryKey(),
  ticketId: integer('ticket_id').notNull().references(() => tickets.id),
  staffName: text('staff_name').notNull(),
  content: text('content').notNull(),
  discordMsgId: text('discord_msg_id'),
  // Who wrote this message: 'staff' (a team member replying from the
  // dashboard), 'customer' (an inbound message that continued the thread), or
  // 'context' (a maintainer's message kept so the thread reads completely; it
  // never created a ticket or a notification), or 'ai' (a reply answerLoops
  // itself posted to the channel).
  authorRole: text('author_role').notNull().default('staff'),
  // The channel's own id for an inbound message. Unique per ticket so a
  // redelivered webhook is stored once, and searched by getTicketByThreadId
  // so a reply to this message finds the ticket it belongs to.
  sourceMessageId: text('source_message_id'),
  createdAt: text('created_at').notNull().default(now),
}, (t) => [
  uniqueIndex('ticket_replies_ticket_source_message_unique')
    .on(t.ticketId, t.sourceMessageId)
    .where(sql`${t.sourceMessageId} IS NOT NULL`),
  index('idx_ticket_replies_source_message')
    .on(t.sourceMessageId)
    .where(sql`${t.sourceMessageId} IS NOT NULL`),
  index('idx_ticket_replies_latest_customer')
    .on(t.ticketId, t.id.desc())
    .where(sql`${t.authorRole} = 'customer'`),
])

export const ticketEvents = pgTable('ticket_events', {
  id: serial('id').primaryKey(),
  ticketId: integer('ticket_id').notNull().references(() => tickets.id),
  eventType: text('event_type').notNull(),
  oldValue: text('old_value'),
  newValue: text('new_value'),
  actor: text('actor'),
  createdAt: text('created_at').notNull().default(now),
})

export const githubRepos = pgTable('github_repos', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().default(1).references(() => orgs.id),
  installationId: integer('installation_id').notNull(),
  owner: text('owner').notNull(),
  repo: text('repo').notNull(),
  isPrivate: integer('is_private').notNull().default(0),
  monitoredEvents: text('monitored_events').notNull().default('both'),
  kbEnabled: integer('kb_enabled').notNull().default(0),
  kbLastSynced: text('kb_last_synced'),
  // Commit the last repo files sync read, so a reviewer can tell which version
  // of the docs the knowledge was built from. NULL for syncs that ran before
  // this column existed (migration 0074).
  kbSyncedCommit: text('kb_synced_commit'),
  kbChunkCount: integer('kb_chunk_count').notNull().default(0),
  // Docs folders an owner picked for the knowledge base sync; NULL means none
  // were picked and every Markdown file is read (migration 0087).
  kbPaths: text('kb_paths').array(),
  // Counts from the last files sync, shown on the repo row (migration 0087).
  kbSyncResult: jsonb('kb_sync_result').$type<RepoSyncResult>(),
  // Days between automatic re-syncs of this repo's docs; NULL is off. Repos
  // connected before migration 0108 are NULL, new ones default to 5.
  syncIntervalDays: integer('sync_interval_days').default(5),
  // When the hourly auto-sync sweep last checked this repo's branch head and
  // the commit SHA it saw (migration 0110).
  lastCheckedAt: text('last_checked_at'),
  lastCheckedCommit: text('last_checked_commit'),
  // Automatic Deflections for this repo — same meaning/default as
  // integrations.autoDeflectEnabled, but GitHub has no integrations row
  // (repos are connected per-repo, not one row per platform), so it lives
  // here instead. See lib/db/schema.ts's integrations table for the doc.
  autoDeflectEnabled: integer('auto_deflect_enabled').notNull().default(0),
  addedAt: text('added_at').notNull().default(now),
}, (t) => ({
  ownerRepoUnique: uniqueIndex('github_repos_owner_repo_unique').on(t.owner, t.repo),
}))

// One row per Discord server an org has connected via the OAuth "Add to
// Discord" flow. A guild can only belong to one org (unique on guildId) —
// mirrors githubRepos: a child table keyed by orgId, not unique-per-org,
// since an org can connect any number of servers.
export const discordGuilds = pgTable('discord_guilds', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().references(() => orgs.id),
  guildId: text('guild_id').notNull(),
  guildName: text('guild_name'),
  channelIds: text('channel_ids'),
  escalationRoleId: text('escalation_role_id'),
  enabled: integer('enabled').notNull().default(1),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
}, (t) => [
  uniqueIndex('discord_guilds_guild_unique').on(t.guildId),
  index('idx_discord_guilds_org').on(t.orgId),
])

export const faqSnapshots = pgTable('faq_snapshots', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().default(1).references(() => orgs.id),
  weekStart: text('week_start').notNull(),
  weekEnd: text('week_end').notNull(),
  content: text('content').notNull(),
  ticketCount: integer('ticket_count').notNull(),
  generatedAt: text('generated_at').notNull().default(now),
  // 'draft' until an owner or admin publishes it; only published snapshots
  // are served (drizzle/0093_faq_snapshot_review.sql).
  status: text('status').notNull().default('draft'),
  publishedAt: text('published_at'),
  publishedBy: integer('published_by').references(() => users.id, { onDelete: 'set null' }),
}, (t) => [
  uniqueIndex('uniq_faq_snapshots_org_draft').on(t.orgId).where(sql`status = 'draft'`),
])

export const notifications = pgTable('notifications', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().default(1).references(() => orgs.id),
  ticketId: integer('ticket_id').references(() => tickets.id),
  type: text('type').notNull(),
  message: text('message').notNull(),
  read: integer('read').notNull().default(0),
  createdAt: text('created_at').notNull().default(now),
})

export const pushSubscriptions = pgTable('push_subscriptions', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().default(1).references(() => orgs.id),
  endpoint: text('endpoint').notNull().unique(),
  p256dh: text('p256dh').notNull(),
  auth: text('auth').notNull(),
  createdAt: text('created_at').notNull().default(now),
})

export const ticketEmbeddings = pgTable('ticket_embeddings', {
  ticketId: integer('ticket_id').primaryKey().references(() => tickets.id),
  vector: text('vector').notNull(),
  model: text('model').notNull(),
  // Written only by the re-embed job (lib/kb/embedding-migration.ts) while a
  // workspace moves to a new embedding model; null otherwise.
  vectorNext: text('vector_next'),
  modelNext: text('model_next'),
  createdAt: text('created_at').notNull().default(now),
})

export const ticketLinks = pgTable(
  'ticket_links',
  {
    ticketId: integer('ticket_id').notNull().references(() => tickets.id),
    relatedId: integer('related_id').notNull().references(() => tickets.id),
    score: doublePrecision('score').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    primaryKey({ columns: [t.ticketId, t.relatedId] }),
    index('idx_ticket_links_ticket').on(t.ticketId),
  ]
)

export const ticketFeedback = pgTable(
  'ticket_feedback',
  {
    id: serial('id').primaryKey(),
    ticketId: integer('ticket_id').notNull().references(() => tickets.id),
    source: text('source').notNull(),
    vote: text('vote').notNull(),
    actor: text('actor').notNull(),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('ticket_feedback_unique').on(t.ticketId, t.source, t.actor),
    index('idx_ticket_feedback_ticket').on(t.ticketId),
  ]
)

export const answerMessages = pgTable('answer_messages', {
  discordMessageId: text('discord_message_id').primaryKey(),
  ticketId: integer('ticket_id').notNull().references(() => tickets.id),
  createdAt: text('created_at').notNull().default(now),
})

export const aiAssessments = pgTable('ai_assessments', {
  ticketId: integer('ticket_id').primaryKey().references(() => tickets.id),
  confidence: doublePrecision('confidence').notNull(),
  answeredFully: integer('answered_fully').notNull(),
  autoDeflected: integer('auto_deflected').notNull().default(0),
  reasoning: text('reasoning'),
  model: text('model'),
  // Why a confident answer was held for review when the channel's own
  // Automatic Deflections switch was on (migration 0103). 'canary_failing'
  // when the workspace holds automatic replies while a canary question fails.
  // 'repo_grounded' when the draft used the configured repositories, which
  // always waits for review. 'language_unconfirmed' when the reviewer could not
  // confirm the draft is in the customer's language (recorded whether or not
  // the channel's switch was on). 'send_unconfirmed' when the answer was sent
  // automatically but the channel never confirmed it, and 'send_queued' when
  // the forum holds it for a moderator; those two keep auto_deflected = 1,
  // because their usage was reserved before the send. NULL otherwise.
  heldReason: text('held_reason').$type<AssessmentHeldReason>(),
  createdAt: text('created_at').notNull().default(now),
})

export type AssessmentHeldReason = 'canary_failing' | 'repo_grounded' | 'language_unconfirmed' | 'send_unconfirmed' | 'send_queued'

export const kbSources = pgTable(
  'kb_sources',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    filename: text('filename').notNull(),
    fileType: text('file_type').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    chunkCount: integer('chunk_count').notNull().default(0),
    // Whether this source's chunks are searchable + served to the website
    // widget. Defaults to 1 (every source before this column, and every
    // importer except Notion). The Notion sync writes 0 — its content stays
    // out of retrieval until the customer publishes it. Kept in lockstep with
    // kb_articles.published by setKBSourcePublished().
    published: integer('published').notNull().default(1),
    // 0 for a URL source imported before section titles carried the page; the
    // re-title pass (lib/kb/retitle-imports.ts) moves it to 1. Every other
    // source is 1 (migration 0086).
    titlesVersion: integer('titles_version').notNull().default(1),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    index('idx_kb_sources_org').on(t.orgId),
    uniqueIndex('kb_sources_url_unique').on(t.orgId, t.filename).where(sql`${t.fileType} = 'url'`),
    // URL sources still waiting for the re-title pass (migration 0086).
    index('idx_kb_sources_retitle_pending').on(t.orgId).where(sql`${t.fileType} = 'url' AND ${t.titlesVersion} = 0`),
    index('idx_kb_sources_published').on(t.published),
  ]
)

// One row per repository file a docs sync has written (migration 0088). The
// blob sha and processing version let a sync skip files that haven't changed
// and redo files processed under older cleanup rules (lib/ingest/docs-file.ts).
export const kbSourceFiles = pgTable(
  'kb_source_files',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    sourceId: integer('source_id').notNull().references(() => kbSources.id, { onDelete: 'cascade' }),
    path: text('path').notNull(),
    blobSha: text('blob_sha').notNull(),
    title: text('title').notNull(),
    chunkCount: integer('chunk_count').notNull().default(0),
    processingVersion: integer('processing_version').notNull(),
    syncedAt: text('synced_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('kb_source_files_source_id_path_key').on(t.sourceId, t.path),
    index('idx_kb_source_files_org').on(t.orgId),
  ]
)

export const kbScrapeUsage = pgTable(
  'kb_scrape_usage',
  {
    orgId: integer('org_id').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    pages: integer('pages').notNull().default(0),
  },
  (t) => [
    primaryKey({ name: 'kb_scrape_usage_pkey', columns: [t.orgId, t.day] }),
    check('kb_scrape_usage_org_id_check', sql`${t.orgId} >= 0`),
    check('kb_scrape_usage_pages_check', sql`${t.pages} >= 0`),
  ]
)

export const kbSiteImportLog = pgTable(
  'kb_site_import_log',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull(),
    siteKey: text('site_key').notNull(),
    kind: text('kind').$type<'import' | 'retry'>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_kb_site_import_log_site').on(t.orgId, t.siteKey, t.kind, t.createdAt),
    check('kb_site_import_log_kind_check', sql`${t.kind} IN ('import', 'retry')`),
  ]
)

export const kbInstall = pgTable(
  'kb_install',
  {
    id: integer('id').primaryKey(),
    installId: uuid('install_id').notNull(),
  },
  (t) => [check('kb_install_id_check', sql`${t.id} = 1`)]
)

export const kbUrlSites = pgTable(
  'kb_url_sites',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    rootUrl: text('root_url').notNull(),
    host: text('host').notNull(),
    pathPrefix: text('path_prefix').notNull(),
    excludePatterns: text('exclude_patterns').array().notNull().default(sql`'{}'::text[]`),
    pageCap: integer('page_cap').notNull(),
    pagesFound: integer('pages_found').notNull().default(0),
    status: text('status').notNull().default('active'),
    batchSeq: integer('batch_seq').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    lastMappedAt: timestamp('last_mapped_at', { withTimezone: true, mode: 'string' }),
    lastSyncedAt: timestamp('last_synced_at', { withTimezone: true, mode: 'string' }),
    lastCrawlFallbackAt: timestamp('last_crawl_fallback_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [
    unique('kb_url_sites_org_id_host_path_prefix_key').on(t.orgId, t.host, t.pathPrefix),
    unique('kb_url_sites_id_org_id_key').on(t.id, t.orgId),
    unique('kb_url_sites_id_org_id_host_key').on(t.id, t.orgId, t.host),
    index('idx_kb_url_sites_host').on(t.host),
    check('kb_url_sites_host_check', sql`${t.host} <> '' AND ${t.host} = lower(${t.host}) AND right(${t.host}, 1) <> '.' AND ${t.host} !~ '[[:space:]]'`),
    check('kb_url_sites_page_cap_check', sql`${t.pageCap} >= 0`),
    check('kb_url_sites_status_check', sql`${t.status} IN ('active', 'deleting')`),
  ]
)

export const kbUrlBatches = pgTable(
  'kb_url_batches',
  {
    siteId: integer('site_id').notNull().references(() => kbUrlSites.id, { onDelete: 'cascade' }),
    seq: integer('seq').notNull(),
    remoteId: text('remote_id'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }),
    lastProgressAt: timestamp('last_progress_at', { withTimezone: true, mode: 'string' }),
    completed: integer('completed').notNull().default(0),
    status: text('status').notNull().default('reserved'),
  },
  (t) => [
    primaryKey({ name: 'kb_url_batches_pkey', columns: [t.siteId, t.seq] }),
    check('kb_url_batches_status_check', sql`${t.status} IN ('reserved', 'running', 'done', 'abandoned')`),
  ]
)

export const kbUrlPages = pgTable(
  'kb_url_pages',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull(),
    siteId: integer('site_id').notNull(),
    url: text('url').notNull(),
    status: text('status').notNull().default('pending'),
    sourceId: integer('source_id').references(() => kbSources.id, { onDelete: 'set null' }),
    title: text('title'),
    markdown: text('markdown'),
    contentHash: text('content_hash'),
    simhash: bigint('simhash', { mode: 'bigint' }),
    chunkCount: integer('chunk_count').notNull().default(0),
    scrapeAttempts: integer('scrape_attempts').notNull().default(0),
    lifetimeScrapeAttempts: integer('lifetime_scrape_attempts').notNull().default(0),
    ingestAttempts: integer('ingest_attempts').notNull().default(0),
    lastError: text('last_error'),
    batchSeq: integer('batch_seq'),
    discoveredAt: timestamp('discovered_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    scrapedAt: timestamp('scraped_at', { withTimezone: true, mode: 'string' }),
    ingestedAt: timestamp('ingested_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [
    foreignKey({
      name: 'kb_url_pages_site_id_org_id_fkey',
      columns: [t.siteId, t.orgId],
      foreignColumns: [kbUrlSites.id, kbUrlSites.orgId],
    }).onDelete('cascade'),
    unique('kb_url_pages_site_id_url_key').on(t.siteId, t.url),
    index('idx_kb_url_pages_site_status').on(t.siteId, t.status),
    index('idx_kb_url_pages_source').on(t.sourceId).where(sql`${t.sourceId} IS NOT NULL`),
    check('kb_url_pages_status_check', sql`${t.status} IN ('pending', 'scraping', 'scraped', 'ingested', 'failed', 'skipped', 'over_cap')`),
  ]
)

// Background queue for KB syncs (Notion workspace, GitHub repo). The enqueue
// points ("Sync now", GitHub push webhook) insert a row and return; the bot
// process sweeps `queued` rows and drives each via POST /api/kb/sync-jobs/run.
// The partial unique index in drizzle/0039_kb_sync_jobs.sql debounces repeat
// enqueues for the same source while one is still active.
export const kbSyncJobs = pgTable(
  'kb_sync_jobs',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    kind: text('kind').notNull(), // 'notion' | 'github_repo' | 'url_site'
    repoId: integer('repo_id'), // github_repos.id when kind = 'github_repo'
    siteId: integer('site_id'),
    siteHost: text('site_host'),
    cancelRequested: boolean('cancel_requested').notNull().default(false),
    stalls: integer('stalls').notNull().default(0),
    idleSlices: integer('idle_slices').notNull().default(0),
    queuedAt: timestamp('queued_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    status: text('status').notNull().default('queued'), // queued | running | succeeded | failed | cancelled
    detail: text('detail'),
    syncedCount: integer('synced_count').notNull().default(0),
    progress: integer('progress').notNull().default(0),
    total: integer('total').notNull().default(0),
    currentItem: text('current_item'), // title of the doc/page currently being embedded, if known
    attempts: integer('attempts').notNull().default(0),
    createdAt: text('created_at').notNull().default(now),
    startedAt: text('started_at'),
    finishedAt: text('finished_at'),
    // Bumped by the worker while it runs; the sweep reclaims a running job only
    // once this goes stale (drizzle/0056_kb_sync_job_lease.sql).
    heartbeatAt: timestamp('heartbeat_at', { withTimezone: true, mode: 'string' }),
    // A queued job is not claimed before this time (cooldown between runs).
    notBefore: timestamp('not_before', { withTimezone: true, mode: 'string' }),
    // Another trigger arrived while this job was running; finishing it queues
    // exactly one follow-up run.
    rerunRequested: boolean('rerun_requested').notNull().default(false),
    // Queued in the background to re-process docs under the current cleanup
    // rules (migration 0088); claimed after other syncs, and turned into a
    // full sync if a push or click arrives while it waits.
    reprocessOnly: boolean('reprocess_only').notNull().default(false),
  },
  (t) => [
    index('idx_kb_sync_jobs_status').on(t.status, t.createdAt),
    uniqueIndex('kb_sync_jobs_one_active')
      .on(t.orgId, t.kind, sql`COALESCE(${t.repoId}, 0)`, sql`COALESCE(${t.siteId}, 0)`)
      .where(sql`status IN ('queued', 'running')`),
    foreignKey({
      name: 'kb_sync_jobs_url_site_fk',
      columns: [t.siteId, t.orgId, t.siteHost],
      foreignColumns: [kbUrlSites.id, kbUrlSites.orgId, kbUrlSites.host],
    }).onDelete('cascade'),
    check('kb_sync_jobs_site_identity', sql`
      (${t.kind} = 'url_site' AND ${t.siteId} IS NOT NULL AND ${t.siteHost} IS NOT NULL AND ${t.repoId} IS NULL)
      OR (${t.kind} <> 'url_site' AND ${t.siteId} IS NULL AND ${t.siteHost} IS NULL)
    `),
    uniqueIndex('kb_sync_jobs_one_running_site_per_org').on(t.orgId)
      .where(sql`${t.kind} = 'url_site' AND ${t.status} = 'running'`),
    uniqueIndex('kb_sync_jobs_one_running_site_per_host').on(t.siteHost)
      .where(sql`${t.kind} = 'url_site' AND ${t.status} = 'running'`),
    index('idx_kb_sync_jobs_site').on(t.siteId).where(sql`${t.siteId} IS NOT NULL`),
  ]
)

// Canary questions (#712, drizzle/0102): questions a workspace pins with the
export type CanaryDriftState = 'new' | 'passing' | 'alerted'

// phrases their answer material must and must not contain, re-checked after
// every sync, after an embedding change, and on demand (lib/kb/canary-runner.ts).
export const kbCanaryQuestions = pgTable(
  'kb_canary_questions',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    question: text('question').notNull(),
    mustInclude: jsonb('must_include').$type<string[]>().notNull().default([]),
    mustNotInclude: jsonb('must_not_include').$type<string[]>().notNull().default([]),
    note: text('note'),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    // Whether a failure may raise an alert (migration 0103): 'new' until it
    // first passes, 'passing' while armed, 'alerted' once its drift alert went
    // out. See lib/kb/canary-alerts.ts.
    driftState: text('drift_state').$type<CanaryDriftState>().notNull().default('new'),
    // When this canary's current drift was listed in a daily email (migration
    // 0105); NULL while it has not been. Cleared when the canary passes again.
    driftReportedAt: timestamp('drift_reported_at', { withTimezone: true, mode: 'string' }),
    // The daily email run that listed it (0105). A run that reached nobody
    // hands its canaries back by clearing the markers carrying its id.
    driftReportedRunId: integer('drift_reported_run_id').references((): AnyPgColumn => digestRuns.id, {
      onDelete: 'set null',
    }),
  },
  (t) => [
    index('idx_kb_canary_questions_org').on(t.orgId, t.id),
    index('idx_kb_canary_questions_drift_run')
      .on(t.driftReportedRunId)
      .where(sql`drift_reported_run_id IS NOT NULL`),
  ]
)

export const kbCanaryRuns = pgTable(
  'kb_canary_runs',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    trigger: text('trigger').$type<'sync' | 'embedding_change' | 'manual'>().notNull(),
    syncJobId: integer('sync_job_id').references(() => kbSyncJobs.id, { onDelete: 'set null' }),
    status: text('status').$type<'running' | 'completed' | 'skipped' | 'failed'>().notNull().default('running'),
    skipReason: text('skip_reason'),
    total: integer('total').notNull().default(0),
    passed: integer('passed').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    errored: integer('errored').notNull().default(0),
    startedBy: integer('started_by').references(() => users.id, { onDelete: 'set null' }),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [
    index('idx_kb_canary_runs_org').on(t.orgId, t.id),
    uniqueIndex('kb_canary_runs_one_running').on(t.orgId).where(sql`status = 'running'`),
  ]
)

export interface CanaryStaleHit {
  phrase: string
  articleId: number
}

export const kbCanaryResults = pgTable(
  'kb_canary_results',
  {
    id: serial('id').primaryKey(),
    runId: integer('run_id').notNull().references(() => kbCanaryRuns.id, { onDelete: 'cascade' }),
    canaryId: integer('canary_id').notNull().references(() => kbCanaryQuestions.id, { onDelete: 'cascade' }),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    outcome: text('outcome').$type<'pass' | 'fail' | 'error'>().notNull(),
    missing: jsonb('missing').$type<string[]>().notNull().default([]),
    stale: jsonb('stale').$type<CanaryStaleHit[]>().notNull().default([]),
    articleIds: jsonb('article_ids').$type<number[]>().notNull().default([]),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    unique('kb_canary_results_run_id_canary_id_key').on(t.runId, t.canaryId),
    index('idx_kb_canary_results_canary').on(t.canaryId, t.runId),
  ]
)

// A connected Notion workspace, one row per org. The pasted internal
// integration token is encrypted at rest (lib/crypto/tokens.ts). Notion has no
// app-private-key path like GitHub, so the token must be persisted. Not read by
// the bot process, so no config_changed trigger.
export const notionConnections = pgTable('notion_connections', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().unique().references(() => orgs.id),
  accessToken: text('access_token').notNull(),
  workspaceName: text('workspace_name'),
  kbSourceId: integer('kb_source_id'),
  kbLastSynced: text('kb_last_synced'),
  kbChunkCount: integer('kb_chunk_count').notNull().default(0),
  // Days between automatic re-syncs; NULL is off (migration 0108).
  syncIntervalDays: integer('sync_interval_days').default(5),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
})

// Running article count per workspace, kept by triggers on kb_articles
// (migration 0116). Application code only reads it; the workspace purge
// removes the row.
export const kbOrgArticleCounts = pgTable('kb_org_article_counts', {
  orgId: integer('org_id').primaryKey().references(() => orgs.id, { onDelete: 'cascade' }),
  n: integer('n').notNull(),
})

export const kbArticles = pgTable(
  'kb_articles',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().default(1).references(() => orgs.id),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    embedding: text('embedding').notNull(),
    // pgvector mirror of `embedding` (same values, [n,n,...] text vs. a real
    // vector), used for ANN search — see lib/db/queries/kb.ts's
    // searchArticles(). Dimension is fixed platform-wide (see
    // lib/ai/embed.ts's KB_EMBEDDING_DIMENSIONS) rather than per-org, so a
    // single index can cover every org — a new write with a mismatched
    // dimension (an org on a custom, non-1536 embedding_model) fails loudly
    // at insert instead of silently going unindexed. NULL only occurs for
    // rows written before this column existed; searchArticles() excludes
    // NULL rows from vector search.
    embeddingVec: vector('embedding_vec', { dimensions: 1536 }),
    model: text('model').notNull(),
    // Written only by the re-embed job (lib/kb/embedding-migration.ts) while a
    // workspace moves to a new embedding model; null otherwise.
    embeddingNext: text('embedding_next'),
    embeddingVecNext: vector('embedding_vec_next', { dimensions: 1536 }),
    modelNext: text('model_next'),
    sourceTicketId: integer('source_ticket_id').references(() => tickets.id),
    sourceId: integer('source_id'),
    sourcePage: integer('source_page'),
    // The repository file this section came from, for docs synced from GitHub
    // (migration 0088). Removing the file's row removes its sections.
    sourceFileId: integer('source_file_id').references(() => kbSourceFiles.id, { onDelete: 'cascade' }),
    // The Notion page this article came from, as Notion's page id (migration
    // 0118). A Notion workspace is one source, so this is what tells its pages
    // apart, the way source_file_id does for a repository's files. Search uses
    // it to limit how many results one page gives. Null for every other source,
    // and for Notion articles written before the column existed, until a sync
    // replaces the workspace's articles.
    sourceDocId: text('source_doc_id'),
    published: integer('published').notNull().default(1),
    // The team member who added the article by hand, promoted a ticket or
    // approved a review item. Null means unknown or automated: articles made
    // before this column existed, and imports and syncs (those carry source_id).
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    // Explicit verification: a person checked the answer is still correct. The
    // hash is of the question and answer they checked (lib/kb/revision.ts); the
    // article reads as verified only while its content still matches it. Only
    // the verify action writes these; imports and syncs never do. Null means
    // never verified.
    verifiedAt: text('verified_at'),
    verifiedBy: integer('verified_by').references(() => users.id, { onDelete: 'set null' }),
    verifiedContentHash: text('verified_content_hash'),
    verificationNote: text('verification_note'),
    // Set on a saved resolution when a repo sync changed documentation related
    // to it (migration 0075). The notice shows only while this is later than
    // updated_at and verified_at (lib/kb/docs-change.ts), so it needs no clearing.
    docsChangedAt: text('docs_changed_at'),
    docsChangedSource: text('docs_changed_source'),
    // Review state, separate from `published` (migration 0091,
    // lib/kb/review-state.ts): 'current', 'needs_review' (stays live, flagged
    // for the team) or 'superseded' (excluded from every answer). The
    // replacement is another article in the workspace or an http(s) link, never
    // both; deleting the replacement article clears the reference but the
    // article stays superseded.
    reviewState: text('review_state').notNull().default('current'),
    reviewStateAt: text('review_state_at'),
    reviewStateBy: integer('review_state_by').references(() => users.id, { onDelete: 'set null' }),
    reviewNote: text('review_note'),
    supersededByArticleId: integer('superseded_by_article_id').references((): AnyPgColumn => kbArticles.id, {
      onDelete: 'set null',
    }),
    supersededByUrl: text('superseded_by_url'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
    // Timestamp copy of updated_at kept by a trigger (migration 0114) for the
    // list sort index; null on rows older than the migration.
    sortAt: timestamp('sort_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [
    index('idx_kb_articles_published').on(t.published),
    index('idx_kb_articles_org_published').on(t.orgId, t.published),
    index('idx_kb_articles_source').on(t.sourceTicketId),
    index('idx_kb_articles_source_id').on(t.sourceId),
    index('idx_kb_articles_source_file').on(t.sourceFileId),
    index('idx_kb_articles_org_review_state').on(t.orgId, t.reviewState),
    index('idx_kb_articles_embedding_vec').using('hnsw', t.embeddingVec.op('vector_cosine_ops')),
  ]
)

// How many answers each article was supplied to as context, one row per
// article per UTC day (see lib/db/queries/kb-usage.ts). A count only: nothing
// about the question, the visitor or the ticket is stored here.
export const kbArticleUsage = pgTable(
  'kb_article_usage',
  {
    articleId: integer('article_id').notNull().references(() => kbArticles.id, { onDelete: 'cascade' }),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    answers: integer('answers').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.articleId, t.day] }),
    index('idx_kb_article_usage_org_day').on(t.orgId, t.day),
  ]
)

// Which articles were supplied to each generated answer (see
// lib/db/queries/kb-answers.ts and drizzle/0062_kb_answer_references.sql).
// Identifiers, the channel, the outcome, the revision hash and the retrieval
// rank only: no question or answer text, no visitor identity, no ticket
// content. The answer id is supplied by the caller so a retry records once.
export const kbAnswers = pgTable(
  'kb_answers',
  {
    id: uuid('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    // 'widget' | 'ticket' | 'discord' | 'agent_api'
    surface: text('surface').notNull(),
    // 'generated' | 'failed'
    outcome: text('outcome').notNull(),
    // Set only for the ticket surface (the ticket this draft was written for);
    // an opaque id, cleared if the ticket is deleted. See drizzle/0063.
    ticketId: integer('ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    index('idx_kb_answers_org_created').on(t.orgId, t.createdAt),
    index('idx_kb_answers_created').on(t.createdAt),
    index('idx_kb_answers_ticket').on(t.ticketId, t.createdAt),
  ]
)

// One row per article per answer. article_id is nulled when the article is
// deleted, and the hash of the revision that was supplied stays, so the trace
// is never rewritten. The unique constraint, not a primary key, because
// article_id is nullable.
export const kbAnswerReferences = pgTable(
  'kb_answer_references',
  {
    id: serial('id').primaryKey(),
    answerId: uuid('answer_id').notNull().references(() => kbAnswers.id, { onDelete: 'cascade' }),
    articleId: integer('article_id').references(() => kbArticles.id, { onDelete: 'set null' }),
    articleContentHash: text('article_content_hash').notNull(),
    rank: integer('rank').notNull(),
    score: doublePrecision('score'),
  },
  (t) => [
    unique('uq_kb_answer_references_answer_article').on(t.answerId, t.articleId),
    index('idx_kb_answer_references_article').on(t.articleId, t.answerId),
  ]
)

// Source support (#437): where an assessment of whether a supplied article
// supports a generated answer is stored. See drizzle/0066 for the design: one
// assessment per answer and method version, one finding per supplied article
// under it, one per claim the judge tied to a passage, human flags in their own
// table, and per-workspace switches that all default to off. Evidence text is
// bounded, opt-in and expires on its own; the findings stay.
export const kbSupportSettings = pgTable('kb_support_settings', {
  orgId: integer('org_id').primaryKey().references(() => orgs.id, { onDelete: 'cascade' }),
  widgetEnabled: integer('widget_enabled').notNull().default(0),
  ticketEnabled: integer('ticket_enabled').notNull().default(0),
  discordEnabled: integer('discord_enabled').notNull().default(0),
  agentApiEnabled: integer('agent_api_enabled').notNull().default(0),
  // Null is unset, which assesses nothing; 0..1 otherwise.
  samplingRate: doublePrecision('sampling_rate'),
  // Most assessments per day; null is unset, which assesses nothing.
  dailyLimit: integer('daily_limit'),
  excerptStorageEnabled: integer('excerpt_storage_enabled').notNull().default(0),
  updatedBy: integer('updated_by').references(() => users.id, { onDelete: 'set null' }),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
})

export const kbSupportAssessments = pgTable(
  'kb_support_assessments',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    answerId: uuid('answer_id').notNull().references(() => kbAnswers.id, { onDelete: 'cascade' }),
    method: text('method').notNull(),
    methodVersion: integer('method_version').notNull(),
    rubricVersion: integer('rubric_version').notNull(),
    // 'completed' | 'failed' | 'skipped'
    executionState: text('execution_state').notNull(),
    skipReason: text('skip_reason'),
    failReason: text('fail_reason'),
    // 'supporting' | 'no_support' | 'inconclusive' | 'not_assessed'
    answerSummary: text('answer_summary').notNull(),
    judgeModel: text('judge_model'),
    similarityFloor: doublePrecision('similarity_floor'),
    judgeInputTokens: integer('judge_input_tokens'),
    judgeOutputTokens: integer('judge_output_tokens'),
    embeddingTokens: integer('embedding_tokens'),
    assessedAt: timestamp('assessed_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    unique('uq_kb_support_assessments_answer_method').on(t.answerId, t.methodVersion, t.rubricVersion),
    index('idx_kb_support_assessments_org_assessed').on(t.orgId, t.assessedAt),
    index('idx_kb_support_assessments_assessed').on(t.assessedAt),
  ]
)

export const kbSupportArticleFindings = pgTable(
  'kb_support_article_findings',
  {
    id: serial('id').primaryKey(),
    assessmentId: integer('assessment_id').notNull().references(() => kbSupportAssessments.id, { onDelete: 'cascade' }),
    // The reference row, not the article: it survives the article's deletion.
    referenceId: integer('reference_id').notNull().references(() => kbAnswerReferences.id, { onDelete: 'cascade' }),
    articleContentHash: text('article_content_hash').notNull(),
    // 'supporting' | 'no_support' | 'inconclusive'; a pair not assessed has no row.
    summary: text('summary').notNull(),
    reasons: text('reasons').array().notNull().default(sql`'{}'::text[]`),
    sharedWithReferenceIds: integer('shared_with_reference_ids').array().notNull().default(sql`'{}'::integer[]`),
  },
  (t) => [
    unique('uq_kb_support_article_findings_assessment_reference').on(t.assessmentId, t.referenceId),
    index('idx_kb_support_article_findings_reference').on(t.referenceId),
  ]
)

export const kbSupportClaimFindings = pgTable(
  'kb_support_claim_findings',
  {
    id: serial('id').primaryKey(),
    articleFindingId: integer('article_finding_id').notNull().references(() => kbSupportArticleFindings.id, { onDelete: 'cascade' }),
    claimIndex: integer('claim_index').notNull(),
    // 'supports' | 'partial' | 'contradicts' | 'inconclusive'; "none" is implicit.
    label: text('label').notNull(),
    passageIndex: integer('passage_index').notNull(),
    claimExcerpt: text('claim_excerpt'),
    passageExcerpt: text('passage_excerpt'),
    evidenceExpiresAt: timestamp('evidence_expires_at', { withTimezone: true, mode: 'string' }),
  },
  (t) => [
    unique('uq_kb_support_claim_findings_article_claim').on(t.articleFindingId, t.claimIndex),
    index('idx_kb_support_claim_findings_expiry')
      .on(t.evidenceExpiresAt)
      .where(sql`${t.claimExcerpt} IS NOT NULL OR ${t.passageExcerpt} IS NOT NULL`),
  ]
)

export const kbSupportFlags = pgTable(
  'kb_support_flags',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    articleFindingId: integer('article_finding_id').notNull().references(() => kbSupportArticleFindings.id, { onDelete: 'cascade' }),
    claimFindingId: integer('claim_finding_id').references(() => kbSupportClaimFindings.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    // 'agree' | 'disagree'
    verdict: text('verdict').notNull(),
    note: text('note'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_kb_support_flags_article_user')
      .on(t.articleFindingId, t.userId)
      .where(sql`${t.claimFindingId} IS NULL AND ${t.userId} IS NOT NULL`),
    uniqueIndex('uq_kb_support_flags_claim_user')
      .on(t.claimFindingId, t.userId)
      .where(sql`${t.claimFindingId} IS NOT NULL AND ${t.userId} IS NOT NULL`),
    index('idx_kb_support_flags_org').on(t.orgId, t.articleFindingId),
  ]
)

// Questions the assistant answered without any knowledge-base coverage,
// captured so a person can review, fine-tune and approve the answer before it
// becomes a published article. Nothing here is searchable or served to anyone
// until approval creates a kb_articles row (see lib/db/queries/kb-review.ts).
// A repeat of the same unseen question bumps `occurrences` on the existing
// pending (or rejected) row instead of adding a new one.
export const kbReviewItems = pgTable(
  'kb_review_items',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    // 'ticket' (community channels and tickets opened through MCP or the API),
    // 'widget', 'discord' (the /ask command) or 'agent_api' (the Agent API and
    // MCP generate_answer tool). See drizzle/0107_review_item_agent_sources.sql.
    source: text('source').notNull(),
    ticketId: integer('ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
    question: text('question').notNull(),
    answer: text('answer').notNull(),
    // The visitor's own words when `question` is the assistant's standalone
    // rewrite of a widget follow-up; null otherwise. Cleared with the text.
    visitorMessage: text('visitor_message'),
    // A reviewer's notes for writing the answer. Never searched or served.
    context: text('context'),
    // Same fixed platform-wide dimension as kb_articles.embedding_vec; used
    // only to fold near-duplicate questions together.
    embeddingVec: vector('embedding_vec', { dimensions: 1536 }),
    // The embedding model that made embeddingVec (the workspace's pin at
    // capture time); duplicates are only folded within one model.
    model: text('model'),
    confidence: doublePrecision('confidence'),
    occurrences: integer('occurrences').notNull().default(1),
    // Per-day cap bookkeeping for repeat-question merges.
    mergeDay: date('merge_day'),
    mergeDayCount: integer('merge_day_count').notNull().default(0),
    // 'pending' | 'approved' | 'rejected' (CHECK constraint in the migration).
    status: text('status').notNull().default('pending'),
    articleId: integer('article_id').references(() => kbArticles.id, { onDelete: 'set null' }),
    reviewedBy: integer('reviewed_by').references(() => users.id, { onDelete: 'set null' }),
    reviewedAt: text('reviewed_at'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    index('idx_kb_review_items_org_status').on(t.orgId, t.status, t.createdAt),
  ]
)

// Append-only history of what happened to knowledge-base articles: who made
// them, who changed them, and each review decision. Rows are never updated.
// `content_hash` is a fingerprint of the question and answer at that moment
// (lib/kb/revision.ts), never a copy of the text, so history survives the review
// text retention purge and does not duplicate article content. Review
// rejections and reopenings happen before any article exists, so `article_id`
// is null for them and `review_item_id` links them to the article once an
// approval creates it. `type` and `origin` are CHECK-constrained in the
// migration. Deleting an article deletes its history, the same as
// kb_article_usage.
export const kbArticleEvents = pgTable(
  'kb_article_events',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    articleId: integer('article_id').references(() => kbArticles.id, { onDelete: 'cascade' }),
    // 'created' | 'promoted' | 'edited' | 'review_approved' | 'review_rejected' | 'review_reopened' | 'verified'
    // | 'flagged_for_review' | 'auto_flagged_for_review' | 'review_flag_cleared' | 'superseded' | 'restored'
    type: text('type').notNull(),
    // Null for automated events (imports and syncs) and for users since deleted.
    actorUserId: integer('actor_user_id').references(() => users.id, { onDelete: 'set null' }),
    // 'manual' | 'ticket_promotion' | 'review_queue' | 'import' | 'sync'
    origin: text('origin').notNull(),
    sourceTicketId: integer('source_ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
    reviewItemId: integer('review_item_id').references(() => kbReviewItems.id, { onDelete: 'set null' }),
    contentHash: text('content_hash'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('idx_kb_article_events_article').on(t.articleId, t.createdAt),
    index('idx_kb_article_events_review_item').on(t.reviewItemId),
    index('idx_kb_article_events_org').on(t.orgId),
  ]
)

export const integrations = pgTable(
  'integrations',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    platform: text('platform').notNull(),
    botToken: text('bot_token'),
    // Legacy plaintext column. New writes leave it NULL; rows written before
    // bot_secret_hash existed are hashed by the migration and re-encrypted
    // into bot_secret_enc the first time they are read (see
    // lib/db/queries/integrations.ts).
    botSecret: text('bot_secret').unique(),
    // SHA-256 (hex) of the per-integration shared secret. Inbound requests are
    // resolved by hashing the presented value and matching this column.
    botSecretHash: text('bot_secret_hash'),
    // The same secret, encrypted at rest, for the platforms that must read it
    // back (Telegram setWebhook secret_token, Discourse/Circle webhook
    // configuration, the bot process's outbound bearer).
    botSecretEnc: text('bot_secret_enc'),
    // Google Chat only: the one-time /connect code, kept apart from
    // bot_secret. The hash is matched on /connect, the encrypted copy lets the
    // settings page show a pending code, and both are cleared when pairing
    // completes.
    pairingCodeHash: text('pairing_code_hash'),
    pairingCodeEnc: text('pairing_code_enc'),
    pairingCodeExpiresAt: text('pairing_code_expires_at'),
    // The account replies are posted as. Discourse: the forum username, sent
    // as the `Api-Username` header on every write. Circle: the member email
    // comments are created as (null posts as the token's admin). Distinct from
    // escalationRoleId, which is the human tagged on low-confidence answers.
    botUsername: text('bot_username'),
    // Circle only: the member id Circle reported as the author of a comment
    // answerLoops posted, so that member's later comments are recognised as
    // answerLoops's own. Learned from the create-comment response, and cleared
    // when the "post replies as" member changes.
    botUserId: text('bot_user_id'),
    // Circle only: JSON array of member ids whose comments are the team's own.
    // They are kept on the ticket as thread context and never open a ticket.
    teamMemberIds: text('team_member_ids'),
    channelIds: text('channel_ids'),
    guildChannelMap: text('guild_channel_map'),
    teamId: text('team_id'),
    webhookSecret: text('webhook_secret'),
    // Telegram only: set when setWebhook last succeeded, so the Integrations
    // UI can distinguish "never registered" / "registered" instead of always
    // showing the same CTA. Cleared implicitly whenever the token changes
    // (see saveTelegramIntegrationAction), since a new token needs a fresh
    // setWebhook call before Telegram will deliver to it.
    webhookRegisteredAt: text('webhook_registered_at'),
    escalationRoleId: text('escalation_role_id'),
    connectedGuildId: text('connected_guild_id'),
    confidenceThreshold: doublePrecision('confidence_threshold').default(0.8),
    enabled: integer('enabled').notNull().default(1),
    // Automatic Deflections — default OFF. When 0, a high-confidence answer
    // is never auto-posted to the customer channel; it's held as a draft for
    // staff Approve/Edit/Dismiss and nothing is posted to the channel (Google
    // Chat alone gets a neutral receipt; see postNeedsHumanReview in
    // lib/ai/agent.ts). When 1, a
    // high-confidence answer auto-posts as before. Distinct from `enabled`
    // above, which gates whether the integration is connected at all.
    autoDeflectEnabled: integer('auto_deflect_enabled').notNull().default(0),
    // Discriminates how outbound email replies choose their From address.
    // 'platform' (default) = platform-hosted RESEND_FROM address. 'oauth' =
    // send through the org's connected Gmail or Outlook mailbox (see
    // emailOauthConnections below and lib/email/reply.ts). 'domain' = use the
    // verified row in emailDomains for this org as the From address.
    emailSendMethod: text('email_send_method').notNull().default('platform'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('integrations_org_platform').on(t.orgId, t.platform),
    index('idx_integrations_bot_secret').on(t.botSecret),
    uniqueIndex('integrations_bot_secret_hash_unique').on(t.botSecretHash),
    uniqueIndex('integrations_pairing_code_hash_unique').on(t.pairingCodeHash),
    index('idx_integrations_org').on(t.orgId),
    // One enabled connection per external workspace/site/space. Slack team
    // ids, Discourse site URLs and Google Chat space names are stored in
    // team_id; inbound events resolve an org from that value alone.
    uniqueIndex('integrations_platform_team_enabled_unique')
      .on(t.platform, t.teamId)
      .where(sql`enabled = 1 AND team_id IS NOT NULL AND platform IN ('slack', 'discourse', 'google_chat')`),
  ]
)

// Verified custom-domain sending and receiving for the email channel. An org
// registers a domain, we hand back Resend's DKIM, return-path (SPF), and
// receiving MX records to paste at their DNS host, then poll status until
// Resend confirms ownership. Once verified, replies use this domain and
// Resend's email.received events route customer mail into the org's tickets.
export const emailDomains = pgTable(
  'email_domains',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id), // an org may register several domains; `domain` is what is unique
    domain: text('domain').notNull(),
    provider: text('provider').notNull().default('resend'),
    providerDomainId: text('provider_domain_id'), // Resend's domain id; needed for get/verify/remove
    dkimRecordName: text('dkim_record_name'),
    dkimRecordValue: text('dkim_record_value'),
    returnPathRecordName: text('return_path_record_name'),
    returnPathRecordValue: text('return_path_record_value'),
    receivingRecordName: text('receiving_record_name'),
    receivingRecordValue: text('receiving_record_value'),
    receivingRecordPriority: integer('receiving_record_priority'),
    dmarcSuggestion: text('dmarc_suggestion'), // informational copy only, not enforced/polled
    // 'pending' | 'verified' | 'failed' — mirrors Resend's DomainStatus,
    // collapsed (not_started/partially_* fold into 'pending')
    status: text('status').notNull().default('pending'),
    lastCheckedAt: text('last_checked_at'),
    verifiedAt: text('verified_at'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [index('idx_email_domains_org').on(t.orgId), uniqueIndex('uniq_email_domains_domain').on(t.domain)]
)

// Send-only Gmail/Outlook OAuth connections (Phase 2/3 of the email
// integration redesign). An org connects its own mailbox; replies send
// through it directly, inheriting its sender reputation. Detection of a
// dead refresh token is unavoidably reactive (Google/Microsoft return a
// generic invalid_grant with no separate "revoked" signal) — see
// lib/email/gmail.ts's send path for the disconnect-on-failure handling.
export const emailOauthConnections = pgTable(
  'email_oauth_connections',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().unique().references(() => orgs.id), // one connection per org for v1
    provider: text('provider').notNull(), // 'gmail' | 'outlook' — both implemented, see lib/email/gmail.ts and lib/email/outlook.ts
    mailboxAddress: text('mailbox_address').notNull(), // shown in UI, from the token response
    accessToken: text('access_token'), // encrypted, short-lived cache — refreshed on demand
    accessTokenExpiresAt: text('access_token_expires_at'),
    refreshToken: text('refresh_token').notNull(), // encrypted
    grantedScope: text('granted_scope').notNull(),
    // 'connected' | 'disconnected' — flips to disconnected on a dead
    // refresh token, detected reactively on the next send attempt
    status: text('status').notNull().default('connected'),
    disconnectedAt: text('disconnected_at'),
    createdAt: text('created_at').notNull().default(now),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [index('idx_email_oauth_connections_org').on(t.orgId)]
)

// Raw-inbound persistence + idempotency + conversation-threading spine for the
// email channel. rfc_message_id is the RFC 5322 Message-ID header — NOT the
// provider's API id — because that's what a customer's reply carries in its
// In-Reply-To/References headers; storing both directions here is what lets a
// reply to an AI answer land on the same ticket instead of spawning a new one.
export const emailMessages = pgTable(
  'email_messages',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    direction: text('direction').notNull(), // 'in' | 'out'
    rfcMessageId: text('rfc_message_id').notNull(),
    // Resend's own internal id for outbound sends — delivery-status webhooks
    // (bounced/complained/delivery_delayed) reference this, not our RFC id.
    providerMessageId: text('provider_message_id').unique(),
    inReplyTo: text('in_reply_to'),
    references: text('references'),
    ticketId: integer('ticket_id').references(() => tickets.id, { onDelete: 'set null' }),
    fromAddr: text('from_addr'),
    toAddr: text('to_addr'),
    subject: text('subject'),
    spamVerdict: text('spam_verdict'),
    // 'received' | 'processed' | 'rejected_spam' | 'rejected_loop' |
    // 'rejected_filter' | 'sent' | 'bounced' | 'delivery_failed'
    status: text('status').notNull().default('received'),
    rawPayload: jsonb('raw_payload'),
    // Inbound only: when a webhook delivery began processing this message.
    // NULL once released after a failure; a stale value means the delivery
    // that claimed it stopped part way. Either lets a retry take it over.
    claimedAt: text('claimed_at'),
    // Outbound only: answerLoops sent this by itself (an automatic answer or
    // acknowledgement) rather than a team member sending or approving it.
    automated: boolean('automated').notNull().default(false),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('email_messages_org_rfc_message_unique').on(t.orgId, t.rfcMessageId),
    index('idx_email_messages_org').on(t.orgId),
    index('idx_email_messages_ticket').on(t.ticketId),
    index('idx_email_messages_in_reply_to').on(t.inReplyTo),
  ]
)

export const invitations = pgTable(
  'invitations',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    email: text('email').notNull(),
    role: text('role').notNull().default('member'),
    token: text('token').notNull().unique(),
    invitedBy: integer('invited_by').references(() => users.id),
    expiresAt: text('expires_at').notNull(),
    acceptedAt: text('accepted_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('idx_invitations_token').on(t.token),
    index('idx_invitations_org').on(t.orgId),
  ]
)

export const aiConfigs = pgTable('ai_configs', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().unique().references(() => orgs.id),
  chatProvider: text('chat_provider').notNull().default('openai'),
  chatModel: text('chat_model').notNull().default('gpt-4o'),
  chatApiKey: text('chat_api_key'),
  chatBaseUrl: text('chat_base_url'),
  embeddingProvider: text('embedding_provider').notNull().default('openai'),
  embeddingModel: text('embedding_model').notNull().default('text-embedding-3-small'),
  embeddingApiKey: text('embedding_api_key'),
  embeddingBaseUrl: text('embedding_base_url'),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
})

export const subscriptions = pgTable('subscriptions', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().unique().references(() => orgs.id),
  planId: text('plan_id').notNull(),
  status: text('status').notNull().default('active'),
  stripeCustomerId: text('stripe_customer_id'),
  stripeSubscriptionId: text('stripe_subscription_id').unique(),
  stripePriceId: text('stripe_price_id'),
  currentPeriodStart: text('current_period_start'),
  currentPeriodEnd: text('current_period_end'),
  cancelAtPeriodEnd: integer('cancel_at_period_end').notNull().default(0),
  trialEndsAt: text('trial_ends_at'),
  // Stripe event.created (unix seconds) of the last webhook event applied to
  // this row — lets the webhook handler reject an out-of-order delivery
  // (e.g. a stale 'active' update arriving after a newer cancellation)
  // instead of blindly overwriting newer state with older state.
  lastEventCreated: integer('last_event_created'),
  // When each trial-ending reminder email was claimed; null = not sent. See
  // lib/billing/trial-reminders.ts.
  trialReminder3dSentAt: timestamp('trial_reminder_3d_sent_at', { withTimezone: true }),
  trialReminder1dSentAt: timestamp('trial_reminder_1d_sent_at', { withTimezone: true }),
  // When the org started paying (checkout completed). The month a trial
  // converts counts plan usage from here, not from the 1st (migration 0109).
  paidStartedAt: timestamp('paid_started_at', { withTimezone: true }),
  // Whether the Stripe subscription has a card to charge, kept current by the
  // webhook. Without one, Pro answers stop at the included allowance.
  hasPaymentMethod: boolean('has_payment_method').notNull().default(false),
  createdAt: text('created_at').notNull().default(now),
  updatedAt: text('updated_at').notNull().default(now),
})

export type OverageChargeStatus = 'pending' | 'invoiced' | 'paid' | 'payment_failed' | 'void'

// One row per org per closed UTC calendar month with Pro overage (migration
// 0109). The snapshot columns are written once when the month is closed; only
// the Stripe ids, status and error change after. See lib/billing/overage-close.ts.
export const overageCharges = pgTable('overage_charges', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
  period: text('period').notNull(), // 'YYYY-MM', UTC
  planId: text('plan_id').notNull(),
  deflections: integer('deflections'),
  included: integer('included'),
  overageUnits: integer('overage_units'),
  blocks: integer('blocks'),
  rateCents: integer('rate_cents'),
  amountCents: integer('amount_cents'),
  status: text('status').$type<OverageChargeStatus>().notNull().default('pending'),
  stripeInvoiceId: text('stripe_invoice_id'),
  stripeInvoiceItemId: text('stripe_invoice_item_id'),
  hostedInvoiceUrl: text('hosted_invoice_url'),
  lastError: text('last_error'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(now),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(now),
}, (t) => [unique('overage_charges_org_period_unique').on(t.orgId, t.period)])

export type BillingAlertKind = 'budget_75' | 'budget_90' | 'budget_100' | 'cap_90'

// Usage alerts already sent (migration 0109), keyed by what they fired against
// so a changed budget or raised allowance alerts again. See
// lib/billing/usage-alerts.ts.
export const billingAlerts = pgTable('billing_alerts', {
  id: serial('id').primaryKey(),
  orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
  scope: text('scope').notNull(), // 'YYYY-MM' or 'trial'
  kind: text('kind').$type<BillingAlertKind>().notNull(),
  basis: integer('basis').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().default(now),
}, (t) => [unique('billing_alerts_unique').on(t.orgId, t.scope, t.kind, t.basis)])

// Included platform AI usage on a paid plan, per workspace per UTC calendar
// month ('YYYY-MM'), in micro-dollars. One upsert per metered call; see
// recordSpend in lib/billing/platform-ai-budget.ts.
export const platformAiUsage = pgTable(
  'platform_ai_usage',
  {
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    period: text('period').notNull(),
    chatSpendMicros: bigint('chat_spend_micros', { mode: 'number' }).notNull().default(0),
    embeddingSpendMicros: bigint('embedding_spend_micros', { mode: 'number' }).notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.orgId, t.period] })],
)

// Dedup table for Stripe webhook deliveries — Stripe does not guarantee
// exactly-once delivery (retries on any non-2xx, or on timeout even after
// we've already applied the event). Our upserts are individually idempotent,
// but this avoids redundant processing and noisy logs on legitimate retries.
export const webhookEvents = pgTable('webhook_events', {
  eventId: text('event_id').primaryKey(),
  processedAt: timestamp('processed_at', { withTimezone: true }).notNull().default(now),
})

export const widgetLeads = pgTable(
  'widget_leads',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    widgetToken: text('widget_token').notNull(),
    email: text('email').notNull(),
    // The question the visitor couldn't get an answer to, when the lead came
    // from the on-failure prompt — NULL for an up-front-gate lead, which has
    // no question yet when it's collected. Without this the team sees a bare
    // address with nothing to follow up on.
    question: text('question'),
    // When this lead was included in an email to the team; NULL until then.
    notifiedAt: timestamp('notified_at', { withTimezone: true }),
    // The daily email run that listed this lead (0105), set with notifiedAt.
    // NULL for leads the older lead emails marked. A run that reached nobody
    // hands its leads back by clearing the markers carrying its id.
    digestRunId: integer('digest_run_id').references((): AnyPgColumn => digestRuns.id, { onDelete: 'set null' }),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('idx_widget_leads_org').on(t.orgId),
    index('idx_widget_leads_email').on(t.email),
    // saveWidgetLead relies on onConflictDoNothing to dedupe. Without a unique
    // constraint there was nothing for it to conflict on — the only unique
    // column was the serial PK, which never collides — so the dedupe silently
    // did nothing and the same address could be inserted without limit from a
    // public endpoint. Scoped per org, since the same person may legitimately
    // be a lead for two different customers.
    uniqueIndex('widget_leads_org_email').on(t.orgId, t.email),
    index('idx_widget_leads_digest_run').on(t.digestRunId).where(sql`digest_run_id IS NOT NULL`),
  ]
)

// The daily email (#833, drizzle/0105). One run per workspace per local date
// it was due: the first claim of (org_id, local_date) wins, freezes the
// checklist counts in `counts`, and writes one delivery row per recipient.
// Retries resend the frozen counts to the failed recipients only. See
// lib/digest/.
export type DigestRunStatus = 'building' | 'built' | 'skipped_empty' | 'no_recipients'
export type DigestDeliveryStatus = 'pending' | 'sent' | 'failed' | 'skipped'

export const digestRuns = pgTable(
  'digest_runs',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    // The New York date the run is for, as 'YYYY-MM-DD'.
    localDate: text('local_date').notNull(),
    // CHECK in the migration.
    status: text('status').$type<DigestRunStatus>().notNull().default('building'),
    // Frozen at build; NULL until then.
    counts: jsonb('counts').$type<Record<string, number>>(),
    // Start of the "since the last email" period; NULL until built.
    windowStart: timestamp('window_start', { withTimezone: true }),
    // End of that period, a little before builtAt so late commits still land
    // in a window. The next run's window starts here. NULL until built.
    windowEnd: timestamp('window_end', { withTimezone: true }),
    builtAt: timestamp('built_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(now),
  },
  (t) => [
    unique('digest_runs_org_local_date_unique').on(t.orgId, t.localDate),
    index('idx_digest_runs_org_built').on(t.orgId, t.builtAt),
  ]
)

export const digestDeliveries = pgTable(
  'digest_deliveries',
  {
    id: serial('id').primaryKey(),
    runId: integer('run_id').notNull().references(() => digestRuns.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    // CHECK in the migration. 'skipped' = no longer eligible at send time.
    status: text('status').$type<DigestDeliveryStatus>().notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    lastAttemptAt: timestamp('last_attempt_at', { withTimezone: true }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
  },
  (t) => [
    unique('digest_deliveries_run_user_unique').on(t.runId, t.userId),
    index('idx_digest_deliveries_open').on(t.runId).where(sql`status IN ('pending', 'failed')`),
  ]
)

// Each time a workspace's AI Chat neared or reached its daily limit
// (drizzle/0105), so the daily email can list it.
export const widgetDailyLimitEvents = pgTable(
  'widget_daily_limit_events',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    // CHECK in the migration.
    kind: text('kind').$type<'near' | 'reached'>().notNull(),
    // The limit in force when it happened.
    dailyLimit: integer('daily_limit').notNull(),
    // When the daily answer counter's window it happened in resets. Unique
    // with orgId and kind, so each kind is recorded once per window.
    windowResetAt: timestamp('window_reset_at', { withTimezone: true }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().default(now),
  },
  (t) => [
    index('idx_widget_daily_limit_events_org').on(t.orgId, t.createdAt),
    unique('widget_daily_limit_events_org_kind_window_unique').on(t.orgId, t.kind, t.windowResetAt),
  ]
)

// A visitor's verdict on one widget answer: a thumbs-down with an optional
// reason and note (drizzle/0084). One row per answer. The question, answer and
// note are scrubbed before they are stored and cleared after the retention
// window; the row, the reason and the cited article ids stay. The cited ids are
// copied from the answer's recorded references when the flag is made, and
// answer_id is nulled rather than cascaded when the answer record is pruned, so
// an unreviewed flag is never deleted with it. Shape checks live in the migration.
export const widgetAnswerFlags = pgTable(
  'widget_answer_flags',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id, { onDelete: 'cascade' }),
    answerId: uuid('answer_id').references(() => kbAnswers.id, { onDelete: 'set null' }),
    // 'up' | 'down'
    verdict: text('verdict').notNull(),
    // 'wrong_information' | 'outdated' | 'did_not_answer' | 'other'
    reason: text('reason'),
    note: text('note'),
    question: text('question').notNull().default(''),
    answer: text('answer').notNull().default(''),
    citedArticleIds: integer('cited_article_ids').array().notNull().default(sql`'{}'::integer[]`),
    leadId: integer('lead_id').references(() => widgetLeads.id, { onDelete: 'set null' }),
    // 'open' | 'resolved' | 'dismissed'
    status: text('status').notNull().default('open'),
    resolvedBy: integer('resolved_by').references(() => users.id, { onDelete: 'set null' }),
    resolvedAt: timestamp('resolved_at', { withTimezone: true, mode: 'string' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'string' }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('uq_widget_answer_flags_answer').on(t.answerId).where(sql`${t.answerId} IS NOT NULL`),
    index('idx_widget_answer_flags_org_status').on(t.orgId, t.status, t.createdAt),
  ]
)

// A workspace's chat widget logo: the small square the upload step produced,
// never the original upload. At most one per workspace. Served by
// app/api/widget/logo/[id]; see lib/images/logo-pipeline.ts.
export const widgetLogos = pgTable('widget_logos', {
  orgId: integer('org_id').primaryKey().references(() => orgs.id),
  contentType: text('content_type').notNull(),
  bytes: bytea('bytes').notNull(),
  // A short fingerprint of the bytes; it versions the logo's address.
  etag: text('etag').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(now),
})

export const csatMessages = pgTable('csat_messages', {
  messageId: text('message_id').primaryKey(),
  ticketId: integer('ticket_id').notNull().references(() => tickets.id),
  createdAt: text('created_at').notNull().default(now),
})

export const csatRatings = pgTable(
  'csat_ratings',
  {
    id: serial('id').primaryKey(),
    ticketId: integer('ticket_id').notNull().references(() => tickets.id),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    rating: smallint('rating').notNull(),
    platform: text('platform').notNull(),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('idx_csat_ratings_org').on(t.orgId),
    index('idx_csat_ratings_ticket').on(t.ticketId),
  ]
)

// Blog newsletter signups. The product previously also had a `waitlist` table
// for pre-launch signups (removed along with the early-access gate once the
// product shipped) — kept distinct on purpose while both existed, since a
// waitlist signup meant "let me into the product" and a newsletter signup
// means "email me new posts."
export const newsletterSubscribers = pgTable(
  'newsletter_subscribers',
  {
    id: serial('id').primaryKey(),
    email: text('email').notNull().unique(),
    unsubscribeToken: text('unsubscribe_token').notNull().unique(),
    unsubscribedAt: text('unsubscribed_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('idx_newsletter_subscribers_token').on(t.unsubscribeToken)]
)

// In-app product feedback board, shown to every signed-in user in every org by
// the dashboard feedback widget. Moderated: other users only see a row once an
// operator approves it (see migration 0046). org_id is the author's workspace,
// kept for display and audit — never a read filter, the board is shared.
export const productFeedback = pgTable(
  'product_feedback',
  {
    id: serial('id').primaryKey(),
    // NULL org/user only for seeded example rows, which have no real author.
    orgId: integer('org_id').references(() => orgs.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'cascade' }),
    authorLabel: text('author_label'),
    body: text('body').notNull(),
    anonymous: integer('anonymous').notNull().default(0),
    status: text('status').notNull().default('pending'), // 'pending' | 'approved' | 'rejected'
    approvedAt: text('approved_at'),
    replyBody: text('reply_body'),
    replyTag: text('reply_tag'),
    repliedAt: text('replied_at'),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('idx_product_feedback_status').on(t.status, t.createdAt),
    index('idx_product_feedback_user').on(t.userId),
  ]
)

// Up-votes on feedback-board entries (migration 0072). One row per person per
// entry — the unique constraint is the "one vote" rule. org_id is the VOTER's
// workspace so hardPurgeOrg can remove the votes a deleted workspace cast, not
// only the votes on its own entries. No direction column: the board has no
// down-vote. Counts are computed at read time in getBoardSnapshot.
export const productFeedbackVotes = pgTable(
  'product_feedback_votes',
  {
    id: serial('id').primaryKey(),
    feedbackId: integer('feedback_id')
      .notNull()
      .references(() => productFeedback.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    orgId: integer('org_id')
      .notNull()
      .references(() => orgs.id, { onDelete: 'cascade' }),
    createdAt: text('created_at').notNull().default(now),
  },
  // The unique index leads with feedback_id, so it also serves every lookup by
  // entry alone; a separate index on that column would only add a write per vote.
  (t) => [unique('product_feedback_votes_unique').on(t.feedbackId, t.userId)]
)

// Operator-authored "what's new" feed, the widget's Updates tab.
export const productUpdates = pgTable(
  'product_updates',
  {
    id: serial('id').primaryKey(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    createdBy: integer('created_by').references(() => users.id, { onDelete: 'set null' }),
    publishedAt: text('published_at').notNull().default(now),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [index('idx_product_updates_published').on(t.publishedAt)]
)

// Agent/MCP API keys. Only the SHA-256 hash is stored — the plaintext key is
// shown once at creation time and is not recoverable, same UX precedent as
// the email integration's one-time webhook secret display.
export const apiKeys = pgTable(
  'api_keys',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    keyHash: text('key_hash').notNull().unique(),
    keyPrefix: text('key_prefix').notNull(),
    name: text('name').notNull(),
    // Least-privilege scopes this key was granted — see lib/agent/scopes.ts.
    // Defaults to the full set so a key created without an explicit choice,
    // and every key predating this column (migration 0038), behaves exactly
    // as before. Validated in application code (normalizeScopes), not by a
    // CHECK constraint.
    scopes: text('scopes')
      .array()
      .notNull()
      .default(sql`ARRAY['kb:read','faq:read','tickets:read','tickets:write','answers:write']::text[]`),
    createdAt: text('created_at').notNull().default(now),
    lastUsedAt: text('last_used_at'),
    expiresAt: text('expires_at'),
    revokedAt: text('revoked_at'),
  },
  (t) => [
    index('idx_api_keys_org').on(t.orgId),
  ]
)

// One row per generate_answer MCP call. Unlike every other channel, this call
// never creates a ticket/ai_assessments row — without a table of its own,
// the org's monthly deflection usage would never reflect API-originated LLM
// spend. highConfidence mirrors ai_assessments.autoDeflected semantics: only
// high-confidence generations count against the plan's deflection limit,
// same as an auto-answered ticket.
export const apiGenerations = pgTable(
  'api_generations',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    // Which credential drove the call. Nullable: rows written before per-key
    // attribution existed have no key, and a key can be deleted from under a
    // historical row without losing the usage record.
    keyId: integer('key_id').references(() => apiKeys.id),
    highConfidence: integer('high_confidence').notNull().default(0),
    createdAt: text('created_at').notNull().default(now),
  },
  (t) => [
    index('idx_api_generations_org').on(t.orgId),
    index('idx_api_generations_key').on(t.keyId),
  ]
)

// Generic per-org flag store — written only by an internal process outside
// this app, read by the main app/bot.
// Exists for manual, per-contract overrides that don't belong in Settings
// (e.g. an enterprise Slack admin requiring outbound-only polling instead of
// the webhook default) — not a general-purpose experiment/rollout system.
// One row per (org, key); value is a plain string so callers decide their
// own encoding ('1'/'0', a plan name, whatever) rather than this table
// enforcing a type.
export const orgFeatureFlags = pgTable(
  'org_feature_flags',
  {
    id: serial('id').primaryKey(),
    orgId: integer('org_id').notNull().references(() => orgs.id),
    key: text('key').notNull(),
    value: text('value').notNull(),
    updatedAt: text('updated_at').notNull().default(now),
  },
  (t) => [
    uniqueIndex('org_feature_flags_org_key').on(t.orgId, t.key),
    index('idx_org_feature_flags_org').on(t.orgId),
  ]
)

// Shared, cross-instance rate-limit counter (#169). lib/ratelimit.ts's
// original in-process Map only sees the traffic hitting one instance, so
// this table backs a Postgres-atomic-upsert limiter that every instance
// shares — see rateLimitShared in lib/ratelimit.ts.
export const rateLimitBuckets = pgTable('rate_limit_buckets', {
  key: text('key').primaryKey(),
  count: integer('count').notNull().default(1),
  resetAt: timestamp('reset_at', { withTimezone: true }).notNull(),
})

// The occasional prompts owners and admins see on self-hosted installs: a
// request to star the repository, and later one to share feedback. One row
// per person per ask ('star' | 'feedback'), so answering one never silences
// the other. "Not now" (snoozedAt) hides that ask for 60 days; "Don't ask
// again" (dismissedAt) and following the link (clickedAt) are permanent.
// lastMoment is the furthest moment of that ask they have been shown; a
// moment is never shown twice. See lib/self-host-prompts/ and
// lib/db/queries/self-host-prompts.ts.
export const selfHostPromptState = pgTable(
  'self_host_prompt_state',
  {
    userId: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    // 'star' | 'feedback'
    ask: text('ask').notNull(),
    snoozedAt: timestamp('snoozed_at', { withTimezone: true }),
    dismissedAt: timestamp('dismissed_at', { withTimezone: true }),
    clickedAt: timestamp('clicked_at', { withTimezone: true }),
    // 'first_answer' | 'milestone_25' | 'milestone_50'
    lastMoment: text('last_moment'),
    lastMomentAt: timestamp('last_moment_at', { withTimezone: true }),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().default(now),
  },
  (t) => [primaryKey({ columns: [t.userId, t.ask] })]
)

// How many times each prompt's link was followed, per moment. No user ids.
export const selfHostPromptClicks = pgTable('self_host_prompt_clicks', {
  // 'first_answer' | 'milestone_25' | 'milestone_50'
  moment: text('moment').primaryKey(),
  clicks: integer('clicks').notNull().default(0),
  lastClickedAt: timestamp('last_clicked_at', { withTimezone: true }),
})

/** The default workspace that owns all data until real auth assigns memberships. */
export const DEFAULT_ORG_ID = 1

export const signupContextEvents = pgTable('signup_context_events', {
  id: uuid('id').defaultRandom().primaryKey(),
  workspaceId: integer('workspace_id').notNull().unique().references(() => orgs.id, { onDelete: 'cascade' }),
  context: uuid('context').notNull(),
  emailDigest: text('email_digest').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('signup_context_events_created_idx').on(table.createdAt)]).enableRLS()

// Daily totals of how this instance's own site chat is used (drizzle/0126).
// No visitor identity or text. See lib/db/queries/widget-usage.ts.
export const widgetUsageDaily = pgTable(
  'widget_usage_daily',
  {
    day: date('day').notNull(),
    area: text('area').notNull(),
    event: text('event').notNull(),
    count: integer('count').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.day, t.area, t.event] })]
)

// Proof of what a visitor answered to the analytics banner. No IP address,
// account or email: consentId is a random value the accepting browser also holds.
export const consentEvents = pgTable('consent_events', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  consentId: uuid('consent_id'),
  choice: text('choice').notNull(),
  noticeVersion: text('notice_version').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('consent_events_created_idx').on(table.createdAt)]).enableRLS()
