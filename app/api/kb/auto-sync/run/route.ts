import { isPlatformBotRequest } from '@/lib/http/bearer-auth'
import { enqueueDueAutoSyncs } from '@/lib/kb/auto-sync'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

// Called only by the bot's hourly auto-sync sweep (bot/index.ts) with
// BOT_SECRET, the same pattern as /api/kb/docs-reprocess/run. Queues an
// ordinary sync job for every connected source whose last sync is older than
// its automatic-sync interval (lib/kb/auto-sync.ts). The jobs are then run by
// the KB sync sweep like any other. Works on self-hosted installs too: the
// sync uses the workspace's own AI key.
export async function POST(request: Request) {
  if (!isPlatformBotRequest(request)) return new Response('Unauthorized', { status: 401 })
  const { queued } = await enqueueDueAutoSyncs()
  return Response.json({ ok: true, queued })
}
