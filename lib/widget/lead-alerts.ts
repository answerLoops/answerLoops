import { createNotification } from '@/lib/db/queries/notifications'
import { sendPushToAll } from '@/lib/push/notify'
import { logger } from '@/lib/logger'

const MOD = 'widget/lead-alerts'

/**
 * The bell line and push text for a new AI Chat lead. The visitor's address is
 * left out: a push can show on a locked screen, and the Leads page has it.
 */
export const NEW_LEAD_MESSAGE = 'A visitor left their email in AI Chat'

/**
 * Tells the team a visitor left their address: one bell notification and a
 * push to every subscribed device. The daily email counts the leads it has not
 * listed yet (widget_leads.notified_at), so there is no separate lead email.
 *
 * Called after a new lead is saved. Never throws and is never awaited by the
 * visitor's request. The bell and the push are attempted independently.
 */
export async function notifyNewWidgetLead(orgId: number): Promise<void> {
  try {
    await createNotification('new_lead', NEW_LEAD_MESSAGE, null, orgId)
  } catch (error) {
    logger.error('lead notification could not be saved', { module: MOD, orgId, error })
  }

  try {
    await sendPushToAll({ title: 'New lead', body: NEW_LEAD_MESSAGE, url: '/leads', tag: 'new-lead' }, orgId)
  } catch (error) {
    logger.warn('lead push failed', { module: MOD, orgId, error })
  }
}
