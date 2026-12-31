/**
 * What we know about a reply that a mailbox provider did not confirm:
 *
 * - 'not_sent': the provider refused the request, or it never reached the
 *   provider. Sending the reply another way is safe.
 * - 'unknown': the request reached the provider but no answer came back (a
 *   timeout, a dropped connection, a server error on the send itself). The
 *   reply may have gone out, so sending it another way could deliver it
 *   twice.
 */
export type UnsentOutcome = 'not_sent' | 'unknown'

export interface SendFailure {
  error: string
  outcome: UnsentOutcome
}

// Network errors raised before a connection is made: nothing reached the
// provider, so nothing was sent.
const NEVER_CONNECTED = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH'])

/** The outcome of a send request that threw instead of returning a response. */
export function outcomeOfThrownSend(error: unknown): UnsentOutcome {
  // fetch puts the network error in `cause`; node:http (lib/http/safe-fetch.ts) throws it as is.
  const e = error as { code?: unknown; cause?: { code?: unknown } } | null
  return [e?.code, e?.cause?.code].some((code) => NEVER_CONNECTED.has(code as string)) ? 'not_sent' : 'unknown'
}

/**
 * The outcome of a send request that got an error response. A 4xx is a
 * refusal (bad request, expired token, quota): nothing was sent. A 5xx on
 * the request that sends may have happened after the message went out.
 */
export function outcomeOfErrorStatus(status: number): UnsentOutcome {
  return status >= 500 ? 'unknown' : 'not_sent'
}

/**
 * Why a stored mailbox connection could not produce an access token:
 *
 * - 'reauth_required': the provider says the grant is gone (revoked, expired,
 *   password changed). Only reconnecting fixes it.
 * - 'temporarily_unavailable': anything else (a network error, a provider
 *   outage, missing app credentials). The connection is left as it is and the
 *   next send tries again.
 */
export type TokenFailure = { error: 'reauth_required' | 'temporarily_unavailable' }

// OAuth error codes that mean the person has to connect the mailbox again.
const REAUTH_ERRORS = new Set(['invalid_grant', 'interaction_required', 'consent_required', 'login_required'])

/** True when an OAuth token endpoint error code means the grant is gone. */
export function isReauthError(code: unknown): boolean {
  return typeof code === 'string' && REAUTH_ERRORS.has(code)
}
