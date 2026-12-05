import { isPlatformBotRequest } from '@/lib/http/bearer-auth'
import { runDailyDigests } from '@/lib/digest/run'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

const MOD = 'api/digest/run'

// Called only by the bot's daily email schedule (bot/index.ts) with BOT_SECRET,
// the same pattern as /api/widget/lead-notifications/run. The mail provider and
// the public origin are configured on the app service, so the bot only decides
// when to call. Each workspace's run for a day is claimed in the database, so a
// repeat or overlapping call never sends the same day's email twice. The body
// carries `retryPending`, which tells the bot whether to call again soon.
export async function POST(request: Request) {
  if (!isPlatformBotRequest(request)) return new Response('Unauthorized', { status: 401 })
  try {
    return Response.json({ ok: true, ...(await runDailyDigests(new Date())) })
  } catch (err) {
    logger.error('daily email run failed', { module: MOD, error: err })
    return Response.json({ error: 'Internal server error' }, { status: 500 })
  }
}
