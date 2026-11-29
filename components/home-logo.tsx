import type { ReactNode } from 'react'
import { MARKETING_URL, marketingSiteEnabled } from '@/lib/site'

interface HomeLogoProps {
  children: ReactNode
  className?: string
}

/**
 * A logo on a platform page that comes before the dashboard (sign-in,
 * checkout), linked to the marketing homepage where there is one.
 *
 * Not "/": on the app host the root redirects to /dashboard, and someone on
 * these pages either is not signed in or does not have access yet, so the
 * dashboard sends them straight back to the page they were on. A self-hosted
 * install has no marketing site, so there the logo is not a link at all.
 */
export function HomeLogo({ children, className = 'inline-flex' }: HomeLogoProps) {
  if (!marketingSiteEnabled()) return <span className={className}>{children}</span>
  return (
    <a href={MARKETING_URL} aria-label="answerLoops home" className={className}>
      {children}
    </a>
  )
}
