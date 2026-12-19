'use client'

import { useSyncExternalStore } from 'react'

const emptySubscribe = () => () => {}

export function LocalDate({
  iso,
  time = false,
}: {
  iso: string
  time?: boolean
}) {
  const d = new Date(iso)
  return (
    <time dateTime={iso} suppressHydrationWarning>
      {time ? d.toLocaleString() : d.toLocaleDateString()}
    </time>
  )
}

export function LocalRelativeTime({
  iso,
  label,
  fallback,
}: {
  iso: string
  label: string
  fallback: string
}) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  )
  const full = mounted ? new Date(iso).toLocaleString() : fallback

  return (
    <time dateTime={iso} title={full}>
      {label}
      <span className="sr-only"> ({full})</span>
    </time>
  )
}
