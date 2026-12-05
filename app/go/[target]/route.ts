import { NextResponse } from 'next/server'
import { auth } from '@/auth'
import { MOMENT_ASK, isPromptAsk, isPromptMoment } from '@/lib/self-host-prompts/moments'
import { PROMPT_TARGET_URLS } from '@/lib/self-host-prompts/copy'
import { recordPromptClick } from '@/lib/db/queries/self-host-prompts'
import { logger } from '@/lib/logger'
import { openWorkspaceLink } from '@/lib/digest/open-link'

// A target made only of digits is a workspace id: the daily email's links.
const WORKSPACE_TARGET = /^\d+$/

/**
 * Two kinds of link share this segment, because Next.js allows only one
 * dynamic segment name at this level:
 *
 * - /go/<orgId>?to=<path>, the daily email's workspace links. A numeric target
 *   is handed to openWorkspaceLink (lib/digest/open-link.ts).
 * - /go/star and /go/feedback, described below.
 *
 * The self-hosted prompts' links: /go/star and /go/feedback. Counts the click
 * for its moment, remembers that the signed-in person followed that ask's
 * link (so they are not asked again), then redirects to the ask's fixed
 * destination.
 *
 * Only the two targets exist, each with one fixed URL; any other
 * non-numeric target is a 404. Nothing in the request can change where a target redirects, and a
 * missing moment, an unknown one, or one that belongs to the other ask still
 * lands on the target's URL, just without being counted. Behind the sign-in
 * gate like the rest of the dashboard: only signed-in owners and admins are
 * ever shown these links.
 */
export async function GET(request: Request, { params }: { params: Promise<{ target: string }> }): Promise<Response> {
  const { target } = await params
  if (WORKSPACE_TARGET.test(target)) return openWorkspaceLink(request, target)
  if (!isPromptAsk(target)) return new NextResponse('Not found', { status: 404 })

  const moment = new URL(request.url).searchParams.get('m')
  if (isPromptMoment(moment) && MOMENT_ASK[moment] === target) {
    try {
      const session = await auth()
      const id = Number(session?.user?.id)
      const userId = Number.isInteger(id) && id > 0 ? id : null
      await recordPromptClick(userId, moment)
    } catch (err) {
      logger.warn('could not record a prompt link click', { module: 'go', target, error: err })
    }
  }
  const res = NextResponse.redirect(PROMPT_TARGET_URLS[target], 302)
  res.headers.set('Cache-Control', 'no-store')
  res.headers.set('X-Robots-Tag', 'noindex')
  return res
}
