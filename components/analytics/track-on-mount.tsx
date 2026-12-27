'use client'
import { useEffect } from 'react'
import { track, type TrackedEvent } from '@/lib/analytics/events'

/** Reports a named action when the page it sits on is shown. */
export function TrackOnMount({ event }: { event: TrackedEvent }) {
  useEffect(() => {
    track(event)
  }, [event])
  return null
}
