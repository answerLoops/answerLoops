'use client'

import { useActionState, useEffect, useRef } from 'react'
import { postReplyAction } from '@/lib/actions/tickets'
import { Button } from '@/components/ui/button'

const PLATFORM_LABELS: Record<string, { button: string; hint: string; success: string }> = {
  github:   { button: 'Send reply to GitHub',   hint: 'Posts as a comment on the GitHub issue',          success: 'Reply posted to GitHub!' },
  slack:    { button: 'Send reply to Slack',     hint: 'Posts in the Slack thread',                      success: 'Reply sent to Slack!' },
  telegram: { button: 'Send reply to Telegram',  hint: 'Posts in the Telegram chat',                     success: 'Reply sent to Telegram!' },
  discourse: { button: 'Send reply to Discourse', hint: 'Posts as a reply in the Discourse topic',        success: 'Reply posted to Discourse!' },
  circle:   { button: 'Send reply to Circle',    hint: 'Posts as a comment on the Circle post',          success: 'Reply posted to Circle!' },
  email:    { button: 'Send reply by email',     hint: 'Replies to the sender\'s email address',         success: 'Reply sent by email!' },
  discord:  { button: 'Send reply to Discord',   hint: 'Posts as "[Response from your name]" in the Discord thread', success: 'Reply sent to Discord!' },
  google_chat: { button: 'Send reply to Google Chat', hint: 'Posts as "[Response from your name]" in the Google Chat space', success: 'Reply sent to Google Chat!' },
  mcp:      { button: 'Save reply',              hint: 'This ticket was opened by an AI agent — there\'s no chat channel to post back into; the reply is saved on the ticket for the agent to read via the API.', success: 'Reply saved!' },
}

export function ReplyForm({ ticketId, sourcePlatform = 'discord', replyingAs }: { ticketId: number; sourcePlatform?: string; replyingAs?: string | null }) {
  const formRef = useRef<HTMLFormElement>(null)
  const [state, formAction, isPending] = useActionState(postReplyAction, null)
  const labels = PLATFORM_LABELS[sourcePlatform] ?? PLATFORM_LABELS.discord

  useEffect(() => {
    if (state === null && !isPending) {
      // initial or post-success
    }
  }, [state, isPending])

  return (
    <form ref={formRef} action={formAction} className="space-y-3">
      <input type="hidden" name="ticketId" value={ticketId} />
      <div>
        <label htmlFor={`reply-${ticketId}`} className="sr-only">Reply</label>
        <textarea id={`reply-${ticketId}`} name="content" rows={4} required placeholder="Type your response to the community member…"
          className="w-full rounded-md border border-gray-200 px-3 py-2 text-sm resize-none" />
      </div>
      {state && 'error' in state && state.error && (
        <p className="text-xs text-red-600">{state.error}</p>
      )}
      {state?.notice && <p className="text-xs text-amber-700">{state.notice}</p>}
      {state && !('error' in state) && !state.notice && (
        <p className="text-xs text-green-600">{labels.success}</p>
      )}
      <div className="flex items-center gap-2">
        <Button type="submit" disabled={isPending}>
          {isPending ? 'Sending…' : labels.button}
        </Button>
        <p className="text-xs text-gray-400">{labels.hint}</p>
      </div>
      {replyingAs && <p className="text-xs text-gray-500">Sent as {replyingAs}.</p>}
    </form>
  )
}
