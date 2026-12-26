'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { markTicketSeenAction, returnTicketToNewRepliesAction } from '@/lib/actions/notifications'

export function MarkTicketSeen({ ticketNumber, hasCustomerReply = false }: {
  ticketNumber: number
  hasCustomerReply?: boolean
}) {
  const router = useRouter()
  const opening = useRef<Promise<unknown> | undefined>(undefined)
  const [pending, startTransition] = useTransition()
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    opening.current = markTicketSeenAction(ticketNumber).catch(() => undefined)
  }, [ticketNumber])

  if (!hasCustomerReply) return null

  return (
    <div>
      <button
        type="button"
        disabled={pending}
        onClick={() => startTransition(async () => {
          setFailed(false)
          try {
            await opening.current
            const { ok } = await returnTicketToNewRepliesAction(ticketNumber)
            if (ok) {
              router.replace('/tickets?newActivity=1&sort=activity')
              return
            }
          } catch {
            // Keep the ticket open so the action can be retried.
          }
          setFailed(true)
        })}
        className="min-h-11 rounded-md px-2 text-sm font-medium text-blue-600 hover:underline disabled:opacity-60"
      >
        {pending ? 'Returning…' : 'Return to New replies'}
      </button>
      {failed && <p role="alert" className="text-xs text-red-700">Couldn’t return this ticket to New replies. Try again.</p>}
    </div>
  )
}
