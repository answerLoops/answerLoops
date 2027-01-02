import crypto from 'crypto'

/**
 * Binds the widget's spend-triggering API calls (chat, lead capture) to the
 * one render that actually checked the embedding origin — see
 * lib/widget/origin.ts and app/widget/[widgetToken]/page.tsx.
 *
 * Without this, the origin allowlist only ever gates the iframe page itself.
 * The embed token is public (it ships in page HTML by design), so anyone who
 * copies it out of page source can call /api/widget/chat or /api/widget/lead
 * directly — no iframe, no Referer, no allowlist check in the path at all —
 * and drive billed usage against the org's quota from anywhere. Minting a
 * short-lived signed token only on a render that passed isEmbedAllowed(), and
 * requiring it on every downstream call, closes that: a caller who never
 * passed the origin check has nothing valid to present.
 *
 * Derived from AUTH_SECRET (already required in production by auth.ts) rather
 * than a new env var, specifically so there is no unconfigured state that
 * silently disables this the way ORIGIN_VERIFY_SECRET did — see Known Issue
 * 114. A domain-separation label keyes the derivation so this token type
 * can never be confused with (or forged via knowledge of how to compute) a
 * session JWT signature.
 */
const RENDER_TOKEN_TTL_MS = 5 * 60_000

// A test render (the "Test your chat" panel, members only) is signed under its
// own label, so its token fails verifyRenderToken and is refused by every route
// that does not ask for it by name.
const VISITOR_KEY_LABEL = 'widget-render-token-v1'
const TEST_KEY_LABEL = 'widget-test-render-token-v1'

function deriveKey(label: string): Buffer {
  const secret = process.env.AUTH_SECRET
  if (!secret) {
    throw new Error('AUTH_SECRET is not set — cannot mint or verify widget render tokens.')
  }
  return crypto.createHmac('sha256', secret).update(label).digest()
}

function sign(key: Buffer, payload: string): string {
  return crypto.createHmac('sha256', key).update(payload).digest('base64url')
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash('sha256').update(a).digest()
  const digestB = crypto.createHash('sha256').update(b).digest()
  return crypto.timingSafeEqual(digestA, digestB)
}

/**
 * Reduce a client address to the unit a token is bound to: the full address
 * for IPv4, the /64 prefix for IPv6 (a single device rotates through its
 * /64 for privacy addressing, so binding to the full address would reject
 * the device's own follow-up calls).
 */
function bindingUnit(ip: string): string {
  const trimmed = ip.trim().toLowerCase()
  if (!trimmed.includes(':') || trimmed.includes('.')) return trimmed
  // Expand `::` so the first four groups are well-defined.
  const [head, tail = ''] = trimmed.split('::')
  const headGroups = head ? head.split(':') : []
  const tailGroups = tail ? tail.split(':') : []
  const missing = Math.max(0, 8 - headGroups.length - tailGroups.length)
  const groups = trimmed.includes('::')
    ? [...headGroups, ...Array(missing).fill('0'), ...tailGroups]
    : headGroups
  return groups
    .slice(0, 4)
    .map((g) => g.replace(/^0+(?=.)/, ''))
    .join(':')
}

/** Short keyed tag of the binding unit; `-` marks a token minted without one. */
function bindingTag(key: Buffer, ip: string | undefined): string {
  if (!ip) return '-'
  return crypto
    .createHmac('sha256', key)
    .update(`ip:${bindingUnit(ip)}`)
    .digest('base64url')
    .slice(0, 22)
}

/**
 * Mint a token proving this widgetToken's current render passed the origin
 * allowlist. When `ip` is given the token is only accepted from that client
 * address (see verifyRenderToken).
 */
export function mintRenderToken(widgetToken: string, ip?: string): string {
  return mint(VISITOR_KEY_LABEL, widgetToken, ip)
}

/** As mintRenderToken, for a signed-in member testing their own chat. */
export function mintTestRenderToken(widgetToken: string, ip?: string): string {
  return mint(TEST_KEY_LABEL, widgetToken, ip)
}

function mint(label: string, widgetToken: string, ip?: string): string {
  const key = deriveKey(label)
  const expiresAt = Date.now() + RENDER_TOKEN_TTL_MS
  const payload = `${widgetToken}.${expiresAt}.${bindingTag(key, ip)}`
  const payloadB64 = Buffer.from(payload, 'utf8').toString('base64url')
  return `${payloadB64}.${sign(key, payload)}`
}

/**
 * Verify a render token was minted for this exact widgetToken, has not
 * expired, and was minted for the same client address as `ip`. A token minted
 * without an address only verifies when no `ip` is supplied.
 */
export function verifyRenderToken(token: unknown, widgetToken: string, ip?: string): boolean {
  return verify(VISITOR_KEY_LABEL, token, widgetToken, ip)
}

/** As verifyRenderToken, for a token from mintTestRenderToken only. */
export function verifyTestRenderToken(token: unknown, widgetToken: string, ip?: string): boolean {
  return verify(TEST_KEY_LABEL, token, widgetToken, ip)
}

function verify(label: string, token: unknown, widgetToken: string, ip?: string): boolean {
  if (typeof token !== 'string' || !token) return false

  const parts = token.split('.')
  if (parts.length !== 2) return false
  const [payloadB64, signature] = parts

  let payload: string
  try {
    payload = Buffer.from(payloadB64, 'base64url').toString('utf8')
  } catch {
    return false
  }

  const payloadParts = payload.split('.')
  if (payloadParts.length !== 3) return false
  const [tokenWidgetToken, expiresAtRaw, tokenBinding] = payloadParts
  const expiresAt = Number(expiresAtRaw)
  if (!tokenWidgetToken || !Number.isFinite(expiresAt)) return false
  if (tokenWidgetToken !== widgetToken) return false
  if (Date.now() > expiresAt) return false

  let key: Buffer
  try {
    key = deriveKey(label)
  } catch {
    return false
  }
  if (!timingSafeStringEqual(signature, sign(key, payload))) return false
  return timingSafeStringEqual(tokenBinding, bindingTag(key, ip))
}
