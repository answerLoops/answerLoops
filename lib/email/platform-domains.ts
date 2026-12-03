import { getDeploymentMode } from '@/lib/billing/plans'

// The answerLoops domains the hosted service sends and receives mail on.
const HOSTED_PLATFORM_DOMAINS = ['answerloops.com', 'answerloops.app']

function domainOf(address: string | undefined): string | null {
  if (!address) return null
  // RESEND_FROM may be "Name <user@domain>" or a bare address.
  const match = /@([^\s>]+)>?\s*$/.exec(address.trim())
  return match ? match[1].toLowerCase() : null
}

/** The domains the platform itself sends from, which no single workspace may claim. */
export function platformEmailDomains(): string[] {
  const domains = new Set(HOSTED_PLATFORM_DOMAINS)
  const fromDomain = domainOf(process.env.RESEND_FROM)
  if (fromDomain) domains.add(fromDomain)
  return [...domains]
}

/**
 * True when a workspace may not use this domain for its own email, because it
 * belongs to the platform the hosted service shares between workspaces. A
 * subdomain counts as the platform domain. On a self-hosted install the
 * operator owns the sending domain and runs their own workspace on it, so
 * nothing is reserved there.
 */
export function isReservedPlatformDomain(domain: string): boolean {
  if (getDeploymentMode() !== 'cloud') return false
  const d = domain.trim().toLowerCase().replace(/\.$/, '')
  return platformEmailDomains().some((p) => d === p || d.endsWith(`.${p}`))
}
