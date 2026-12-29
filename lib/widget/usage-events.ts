/** The steps counted for the instance's own site chat (see public/widget.js). */
export const WIDGET_USAGE_EVENTS = ['shown', 'opened', 'asked_typed', 'asked_starter', 'follow_up'] as const
export const WIDGET_USAGE_AREAS = ['website', 'docs'] as const

export type WidgetUsageEvent = (typeof WIDGET_USAGE_EVENTS)[number]
export type WidgetUsageArea = (typeof WIDGET_USAGE_AREAS)[number]

export function isWidgetUsageEvent(value: unknown): value is WidgetUsageEvent {
  return (WIDGET_USAGE_EVENTS as readonly unknown[]).includes(value)
}

export function isWidgetUsageArea(value: unknown): value is WidgetUsageArea {
  return (WIDGET_USAGE_AREAS as readonly unknown[]).includes(value)
}
