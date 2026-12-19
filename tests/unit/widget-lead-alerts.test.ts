import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

/**
 * notifyNewWidgetLead (lib/widget/lead-alerts.ts): a new AI Chat lead rings
 * the bell and pushes to subscribed devices, and sends no email. The daily
 * email counts the leads it has not listed yet. It runs after the visitor's
 * response, so it must never throw, and the bell and the push are tried
 * independently.
 */

const h = vi.hoisted(() => ({
  createNotification: vi.fn(),
  sendPushToAll: vi.fn(),
  sendSystemEmail: vi.fn(),
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

vi.mock('@/lib/db/queries/notifications', () => ({ createNotification: h.createNotification }))
vi.mock('@/lib/push/notify', () => ({ sendPushToAll: h.sendPushToAll }))
// Any team email would go through this sender; a lead sends none.
vi.mock('@/lib/email/system', () => ({ sendSystemEmail: h.sendSystemEmail, systemEmailConfigured: () => true }))
vi.mock('@/lib/logger', () => ({ logger: h.logger }))

import { NEW_LEAD_MESSAGE, notifyNewWidgetLead } from '@/lib/widget/lead-alerts'

beforeEach(() => {
  vi.clearAllMocks()
  h.createNotification.mockResolvedValue(undefined)
  h.sendPushToAll.mockResolvedValue(undefined)
  h.sendSystemEmail.mockResolvedValue(true)
})

describe('notifyNewWidgetLead', () => {
  it('rings the bell and pushes once, linking to the Leads page, and sends no email', async () => {
    await notifyNewWidgetLead(7)
    expect(h.createNotification).toHaveBeenCalledExactlyOnceWith('new_lead', NEW_LEAD_MESSAGE, null, 7)
    expect(h.sendPushToAll).toHaveBeenCalledExactlyOnceWith(
      { title: 'New lead', body: NEW_LEAD_MESSAGE, url: '/leads', tag: 'new-lead' },
      7
    )
    expect(h.sendSystemEmail).not.toHaveBeenCalled()
  })

  it("keeps the visitor's address out of the bell and the push", async () => {
    await notifyNewWidgetLead(7)
    expect(JSON.stringify([h.createNotification.mock.calls, h.sendPushToAll.mock.calls])).not.toContain('@')
  })

  it('still pushes when the bell cannot be saved, and logs it without throwing', async () => {
    h.createNotification.mockRejectedValue(new Error('db down'))
    await expect(notifyNewWidgetLead(7)).resolves.toBeUndefined()
    expect(h.sendPushToAll).toHaveBeenCalledTimes(1)
    expect(h.logger.error).toHaveBeenCalledWith('lead notification could not be saved', expect.objectContaining({ orgId: 7 }))
  })

  it('still rings the bell when the push fails, and logs it without throwing', async () => {
    h.sendPushToAll.mockRejectedValue(new Error('push down'))
    await expect(notifyNewWidgetLead(7)).resolves.toBeUndefined()
    expect(h.createNotification).toHaveBeenCalledTimes(1)
    expect(h.logger.warn).toHaveBeenCalledWith('lead push failed', expect.objectContaining({ orgId: 7 }))
  })
})

describe('lead routes', () => {
  const read = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf-8')

  it('tells a first submission from a repeat in the same statement that saves it', () => {
    const q = read('lib/db/queries/widget-leads.ts')
    expect(q).toContain('(xmax = 0)')
    expect(q).toContain('isNew')
  })

  it('notify only for a new lead, after the response', () => {
    for (const route of ['app/api/widget/lead/route.ts', 'app/api/widget/flag/route.ts']) {
      expect(read(route)).toContain("import { notifyNewWidgetLead } from '@/lib/widget/lead-alerts'")
      expect(read(route)).toContain('if (saved?.isNew) after(() => notifyNewWidgetLead(org.id))')
    }
  })
})
