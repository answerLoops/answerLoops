import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { logger } from '@/lib/logger'
import type { EmailOauthConnection } from '@/lib/db/queries/email-oauth'
import { updateOauthAccessToken } from '@/lib/db/queries/email-oauth'
import {
  isReauthError,
  outcomeOfErrorStatus,
  outcomeOfThrownSend,
  type SendFailure,
  type TokenFailure,
} from '@/lib/email/send-outcome'

const MOD = 'email/outlook'
// offline_access is what yields a refresh_token (Microsoft's equivalent of
// Google's access_type:'offline'); Mail.Send is the only delegated
// permission requested — no inbox read access.
const OUTLOOK_SCOPE = 'openid email offline_access Mail.Send'
const AUTHORIZE_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize'
const TOKEN_URL = 'https://login.microsoftonline.com/common/oauth2/v2.0/token'
const GRAPH_BASE = 'https://graph.microsoft.com/v1.0'

function redirectUri(): string {
  const base = process.env.OUTLOOK_REDIRECT_URI
  if (base) return base
  const appBase = process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'http://localhost:3000'
  return `${appBase}/api/email/outlook/callback`
}

function credentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.OUTLOOK_CLIENT_ID
  const clientSecret = process.env.OUTLOOK_CLIENT_SECRET
  if (MOCK_EXTERNALS || !clientId || !clientSecret) return null
  return { clientId, clientSecret }
}

export function buildOutlookAuthUrl(state: string): string | { error: string } {
  const creds = credentials()
  if (!creds) return { error: 'Outlook OAuth is not configured — OUTLOOK_CLIENT_ID/OUTLOOK_CLIENT_SECRET missing' }

  const url = new URL(AUTHORIZE_URL)
  url.searchParams.set('client_id', creds.clientId)
  url.searchParams.set('response_type', 'code')
  url.searchParams.set('redirect_uri', redirectUri())
  url.searchParams.set('response_mode', 'query')
  url.searchParams.set('scope', OUTLOOK_SCOPE)
  url.searchParams.set('state', state)
  return url.toString()
}

interface OutlookTokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  error?: string
  error_description?: string
}

interface ExchangedOutlookTokens {
  accessToken: string
  refreshToken: string
  expiresAt: string
  scope: string
  mailboxAddress: string
}

export async function exchangeOutlookCode(code: string): Promise<ExchangedOutlookTokens | { error: string }> {
  const creds = credentials()
  if (!creds) return { error: 'Outlook OAuth is not configured' }

  try {
    const tokenRes = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri(),
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        scope: OUTLOOK_SCOPE,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const tokenData = (await tokenRes.json()) as OutlookTokenResponse
    if (!tokenRes.ok || !tokenData.access_token || !tokenData.refresh_token) {
      logger.error('Outlook code exchange failed', { module: MOD, error: tokenData.error, description: tokenData.error_description })
      return { error: tokenData.error_description ?? 'Failed to complete Outlook authorization' }
    }

    const meRes = await fetch(`${GRAPH_BASE}/me?$select=mail,userPrincipalName`, {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(10_000),
    })
    const me = (await meRes.json()) as { mail?: string; userPrincipalName?: string }
    const mailboxAddress = me.mail ?? me.userPrincipalName ?? null
    if (!meRes.ok || !mailboxAddress) return { error: 'Could not determine the connected Outlook address' }

    return {
      accessToken: tokenData.access_token,
      refreshToken: tokenData.refresh_token,
      expiresAt: new Date(Date.now() + (tokenData.expires_in ?? 3600) * 1000).toISOString(),
      scope: tokenData.scope ?? OUTLOOK_SCOPE,
      mailboxAddress,
    }
  } catch (err) {
    logger.error('Outlook code exchange threw', { module: MOD, error: err })
    return { error: 'Failed to complete Outlook authorization' }
  }
}

// Returns a usable access token, refreshing if the cached one is expired or
// missing. Kept as a pure token operation — does NOT touch connection status
// in the DB on failure; the caller decides what each failure means for the
// send path (see lib/email/reply.ts). Only Microsoft saying the grant is gone
// is 'reauth_required'; a network error or an outage is temporary. Microsoft
// issues a new refresh token on every refresh, and it replaces the stored one.
export async function getValidOutlookAccessToken(
  connection: EmailOauthConnection
): Promise<string | TokenFailure> {
  const creds = credentials()
  if (!creds) {
    logger.error('Outlook OAuth is not configured — cannot use the connected mailbox', { module: MOD, orgId: connection.org_id })
    return { error: 'temporarily_unavailable' }
  }

  const stillValid =
    connection.access_token &&
    connection.access_token_expires_at &&
    new Date(connection.access_token_expires_at).getTime() > Date.now() + 60_000

  if (stillValid) return connection.access_token as string

  try {
    const tokenRes = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: connection.refresh_token,
        client_id: creds.clientId,
        client_secret: creds.clientSecret,
        scope: OUTLOOK_SCOPE,
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const tokenData = (await tokenRes.json().catch(() => ({}))) as OutlookTokenResponse
    if (!tokenRes.ok || !tokenData.access_token) {
      if (isReauthError(tokenData.error)) {
        logger.warn('Outlook refresh token is no longer valid', { module: MOD, orgId: connection.org_id, error: tokenData.error })
        return { error: 'reauth_required' }
      }
      logger.warn('Outlook token refresh failed for now — will try again on the next send', {
        module: MOD,
        orgId: connection.org_id,
        status: tokenRes.status,
        error: tokenData.error,
      })
      return { error: 'temporarily_unavailable' }
    }

    const expiresAt = new Date(Date.now() + (tokenData.expires_in ?? 3600) * 1000).toISOString()
    const rotated = tokenData.refresh_token && tokenData.refresh_token !== connection.refresh_token ? tokenData.refresh_token : null
    await updateOauthAccessToken(connection.org_id, tokenData.access_token, expiresAt, rotated)

    return tokenData.access_token
  } catch (err) {
    logger.warn('Outlook token refresh threw — will try again on the next send', { module: MOD, orgId: connection.org_id, error: err })
    return { error: 'temporarily_unavailable' }
  }
}

// Microsoft has no direct token-revoke endpoint the way Google does — the
// real revoke is the user removing the app from their My Apps page.
// answerLoops's own "Disconnect" only needs to stop using the token, which
// deleting the connection row already achieves; this is a documented no-op
// kept as a function so the call site in disconnectOauthAction stays
// provider-symmetric with Gmail's revokeGmailToken.
export async function revokeOutlookToken(_refreshToken: string): Promise<void> {
  // No-op — see comment above.
}

// Threading headers ride along as MAPI extended properties, the only way the
// Mail.Send-only sendMail call can carry them: String 0x1042 is In-Reply-To
// and String 0x1039 is References. Exchange assigns the Message-ID itself.
const IN_REPLY_TO_PROPERTY = 'String 0x1042'
const REFERENCES_PROPERTY = 'String 0x1039'

type OutlookSendParams = {
  to: string
  from: string
  subject: string
  text: string
  inReplyTo?: string
  references?: string
  replyTo?: string
}

function sendMailBody(params: OutlookSendParams, withThreading: boolean): string {
  const threading = [
    ...(params.inReplyTo ? [{ id: IN_REPLY_TO_PROPERTY, value: params.inReplyTo }] : []),
    ...(params.references ? [{ id: REFERENCES_PROPERTY, value: params.references }] : []),
  ]
  return JSON.stringify({
    message: {
      subject: params.subject,
      body: { contentType: 'Text', content: params.text },
      toRecipients: [{ emailAddress: { address: params.to } }],
      ...(params.replyTo ? { replyTo: [{ emailAddress: { address: params.replyTo } }] } : {}),
      ...(withThreading && threading.length > 0 ? { singleValueExtendedProperties: threading } : {}),
    },
    saveToSentItems: true,
  })
}

// One sendMail call, which needs only the Mail.Send permission answerLoops
// asks for. Graph answers 202 with no body, so the Message-ID Exchange
// assigned is never known here; the customer's reply still threads through
// the References and In-Reply-To values it carries back.
export async function sendOutlook(accessToken: string, params: OutlookSendParams): Promise<{ success: true } | SendFailure> {
  const headers = { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' }
  const hasThreading = Boolean(params.inReplyTo || params.references)

  const attempt = (withThreading: boolean) =>
    fetch(`${GRAPH_BASE}/me/sendMail`, {
      method: 'POST',
      headers,
      body: sendMailBody(params, withThreading),
      signal: AbortSignal.timeout(10_000),
    })

  try {
    let res = await attempt(hasThreading)
    if (res.status === 400 && hasThreading) {
      // A 400 means nothing was sent. If the threading properties were the
      // problem, the reply is still worth sending without them: the
      // customer's mail client shows less thread context, nothing more.
      logger.warn('Outlook refused the threading properties — sending without them', {
        module: MOD,
        body: await res.text().catch(() => ''),
      })
      res = await attempt(false)
    }
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      logger.error('Outlook send failed', { module: MOD, status: res.status, body })
      return { error: `Outlook API returned ${res.status}`, outcome: outcomeOfErrorStatus(res.status) }
    }
    return { success: true }
  } catch (err) {
    logger.error('Outlook send threw', { module: MOD, error: err })
    return { error: 'Outlook send failed', outcome: outcomeOfThrownSend(err) }
  }
}
