import crypto from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { CONSENT_CHOICES, type ConsentRecord } from '@/lib/analytics/consent'
import { recordConsent } from '@/lib/db/queries/consent'
import { rateLimitShared } from '@/lib/ratelimit'
import { readBodyCapped } from '@/lib/http/read-body-capped'
import { clientIp } from '@/lib/http/client-ip'
import { verifyOriginProxy } from '@/lib/http/origin-guard'
import { logger } from '@/lib/logger'
import { getRequestId } from '@/lib/request-id'

const MOD = 'api/consent'
const IP_MAX = 10
const IP_WINDOW_MS = 60_000
const MAX_BODY_BYTES = 1024
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOTICE_VERSION = /^\d{4}-\d{2}-\d{2}$/

function parse(raw: string): ConsentRecord | null {
  let body: Record<string, unknown>
  try {
    body = JSON.parse(raw) ?? {}
  } catch {
    return null
  }
  const choice = CONSENT_CHOICES.find((c) => c === body.choice)
  const { consentId = null, noticeVersion } = body
  if (!choice) return null
  if (consentId !== null && (typeof consentId !== 'string' || !UUID.test(consentId))) return null
  if (typeof noticeVersion !== 'string' || !NOTICE_VERSION.test(noticeVersion)) return null
  return { choice, consentId, noticeVersion }
}

// Public: the banner is answered before anyone has an account.
export async function POST(req: NextRequest) {
  const originRejection = verifyOriginProxy(req)
  if (originRejection) return originRejection

  // Hashed so the rate limit table holds no readable address.
  const ipKey = crypto.createHash('sha256').update(clientIp(req)).digest('hex')
  const limit = await rateLimitShared(`consent-ip:${ipKey}`, IP_MAX, IP_WINDOW_MS)
  if (!limit.ok) return NextResponse.json({ error: 'Too many requests' }, { status: 429 })

  const raw = await readBodyCapped(req, MAX_BODY_BYTES)
  if (raw === null) return NextResponse.json({ error: 'Request body too large' }, { status: 413 })

  const record = parse(raw)
  if (!record) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })

  try {
    await recordConsent(record)
  } catch (error) {
    logger.error('consent record failed', { module: MOD, requestId: getRequestId(req), error })
    return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  }
  return new NextResponse(null, { status: 204 })
}
