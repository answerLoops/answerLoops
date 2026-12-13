import { isPlatformBotRequest } from '@/lib/http/bearer-auth'
import { getDeploymentMode, overagePriceId } from '@/lib/billing/plans'
import { runOverageClose } from '@/lib/billing/overage-close'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MOD = 'api/billing/overage/run'

// Called only by the bot's hourly overage sweep (bot/index.ts) with BOT_SECRET,
// the same pattern as /api/billing/trial-reminders/run. Closes the last UTC
// month's Pro overage and invoices it; every step is safe to repeat.
export async function POST(request: Request) {
  if (!isPlatformBotRequest(request)) return new Response('Unauthorized', { status: 401 })
  // Only the hosted service bills.
  if (getDeploymentMode() !== 'cloud') {
    return Response.json({ ok: true, considered: 0, invoiced: 0, failed: 0, retryPending: false })
  }
  // Without the overage price nothing could be invoiced, so no month is
  // snapshotted either: the run waits until billing is configured.
  if (!overagePriceId()) {
    logger.error('overage close skipped: STRIPE_PRICE_PRO_OVERAGE is not set', { module: MOD })
    return Response.json({ error: 'Overage price is not configured' }, { status: 500 })
  }
  try {
    return Response.json({ ok: true, ...(await runOverageClose()) })
  } catch (err) {
    logger.error('overage close failed', { module: MOD, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
