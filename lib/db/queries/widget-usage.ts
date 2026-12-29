import { sql } from 'drizzle-orm'
import { getDb } from '../drizzle'
import { widgetUsageDaily } from '../schema'
import type { WidgetUsageArea, WidgetUsageEvent } from '@/lib/widget/usage-events'

/** Adds one to today's (UTC) total for this step. */
export async function countWidgetUsage(area: WidgetUsageArea, event: WidgetUsageEvent): Promise<void> {
  await getDb()
    .insert(widgetUsageDaily)
    .values({ day: sql`(now() AT TIME ZONE 'UTC')::date`, area, event, count: 1 })
    .onConflictDoUpdate({
      target: [widgetUsageDaily.day, widgetUsageDaily.area, widgetUsageDaily.event],
      set: { count: sql`${widgetUsageDaily.count} + 1` },
    })
}
