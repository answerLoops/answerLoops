import { MOCK_EXTERNALS } from '@/lib/mock-mode'
import { getIntegration } from '@/lib/db/queries/integrations'
import { logger } from '@/lib/logger'
import { discourseFetch } from '@/lib/discourse/client'
import { failedWithError, failedWithStatus, QUEUED, REJECTED, sentAs, type SendResult } from '@/lib/channels/send-result'

const MOD = 'discourse/send'

/**
 * Discourse refuses a post when the same ordinary (non-staff) account posted
 * the same text anywhere on the forum in the last 5 minutes (its
 * `unique_posts_mins` setting). Our review acknowledgments are fixed text, so
 * without this the second person to get one in that window would hear nothing.
 *
 * The line is an HTML comment: it makes the text differ between topics and
 * readers don't see it. It names the topic only, never the attempt, so a
 * repeated send stays identical and Discourse can still recognize it as one.
 * It goes first because after a code block that was never closed it would
 * show up as part of the code.
 */
function withTopicMarker(content: string, topicId: string): string {
  return `<!-- answerloops:topic-${topicId} -->\n\n${content}`
}

/**
 * Post a reply into a Discourse topic as the configured bot user. `topicId`
 * is the numeric topic id — `lib/channels/post-reply.ts` always passes the
 * topic id here (every caller resolves `threadId ?? channelId`, and the
 * ingest route sets `threadId` to the topic id).
 *
 * When the forum holds posts for approval, Discourse answers 200 with
 * `action: 'enqueued'` and no post id: that is 'queued'. Any other success
 * without an id is 'unknown'.
 */
export async function postToDiscourseTopic(
  topicId: string,
  content: string,
  orgId: number
): Promise<SendResult> {
  if (MOCK_EXTERNALS) return sentAs(`mock-discourse-${topicId}`)

  const integration = await getIntegration(orgId, 'discourse')
  const apiKey = integration?.bot_token
  const siteUrl = integration?.team_id
  const apiUsername = integration?.bot_username
  if (!apiKey || !siteUrl || !apiUsername) {
    logger.warn('Discourse integration not fully configured — skipping send', {
      module: MOD,
      orgId,
      hasKey: !!apiKey,
      hasSite: !!siteUrl,
      hasUsername: !!apiUsername,
    })
    return REJECTED
  }

  let res: Response
  try {
    res = await discourseFetch(
      { siteUrl, apiKey, apiUsername },
      '/posts.json',
      { method: 'POST', body: JSON.stringify({ topic_id: Number(topicId), raw: withTopicMarker(content, topicId) }) }
    )
  } catch (err) {
    logger.error('failed to reach Discourse site', { module: MOD, orgId, topicId, error: err })
    return failedWithError(err)
  }

  if (!res.ok) {
    logger.error('failed to post Discourse reply', { module: MOD, orgId, topicId, status: res.status })
    return failedWithStatus(res.status)
  }

  const data = (await res.json().catch(() => null)) as { id?: number; action?: string } | null
  if (data?.id == null && data?.action === 'enqueued') {
    logger.info('Discourse is holding the reply for a moderator', { module: MOD, orgId, topicId })
    return QUEUED
  }
  if (data?.id == null) logger.warn('Discourse accepted the reply but returned no post id', { module: MOD, orgId, topicId, status: res.status })
  return sentAs(data?.id)
}
