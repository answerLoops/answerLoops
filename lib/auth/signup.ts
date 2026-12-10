import { eq } from 'drizzle-orm'
import { startTrial } from '@/lib/billing/trial'
import { getDb } from '@/lib/db/drizzle'
import { orgs } from '@/lib/db/schema'
import { sendSignupAlertEmail, sendWelcomeEmail } from '@/lib/email/send'
import { logger } from '@/lib/logger'

/**
 * Why a trial is starting, which decides what the emails say.
 *
 * - `new-account`: the person has just created their account and workspace.
 * - `existing-account`: the account and workspace already existed and are only
 *   now starting their one trial, such as an account from before the
 *   card-free trial signing in again. Nothing new was created, so the emails
 *   must not say a workspace was created or thank them for signing up.
 */
export type TrialTrigger = 'new-account' | 'existing-account'

/**
 * Starts the one card-free trial for an org and welcomes the person in.
 *
 * Called once someone has accepted the terms (see lib/actions/terms.ts), and
 * on sign-in for an existing account that has never had a trial. Failure here
 * must not break the caller: an error leaves the org with no subscription,
 * which the access gate treats as "needs to subscribe", and the next sign-in
 * tries again. The welcome email goes out only when a trial actually started,
 * so someone refused a second trial is not greeted as if they had begun one;
 * mail trouble never fails the caller either.
 */
export async function beginTrial(input: {
  userId: number
  orgId: number
  email: string
  name: string | null
  providerAccountId: string | null
  trigger: TrialTrigger
}): Promise<void> {
  const { userId, orgId, email, name, providerAccountId, trigger } = input
  try {
    const outcome = await startTrial({ orgId, userId, email, providerSubject: providerAccountId })
    if (outcome.status !== 'started') {
      logger.info('No welcome email: trial did not start', { module: 'auth/signup', orgId, status: outcome.status })
      return
    }
    try {
      if (trigger === 'existing-account') {
        const [org] = await getDb().select({ createdAt: orgs.createdAt }).from(orgs).where(eq(orgs.id, orgId)).limit(1)
        await sendSignupAlertEmail({ email, name, orgId, existingWorkspaceCreatedAt: org?.createdAt ?? null })
        await sendWelcomeEmail(email, name, { returning: true })
      } else {
        await sendSignupAlertEmail({ email, name, orgId })
        await sendWelcomeEmail(email, name)
      }
    } catch (err) {
      logger.error('Welcome email failed after trial start', { module: 'auth/signup', orgId, error: err })
    }
  } catch (err) {
    logger.error('Trial start failed', { module: 'auth/signup', orgId, error: err })
  }
}
