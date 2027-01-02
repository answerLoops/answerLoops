'use client'

import { useState } from 'react'
import Link from 'next/link'
import { Button } from '@/components/ui/button'
import { startNewChat, testStorageKey } from '@/lib/widget/transcript'

/**
 * "Test your chat": the real chat page, framed here in test mode. The server
 * grants test mode from the signed-in session (app/widget/[widgetToken]/page.tsx).
 */
export function WidgetTestPanel({ token, hasKnowledge }: { token: string; hasKnowledge: boolean }) {
  // A new key reloads the frame, which picks up the saved settings.
  const [run, setRun] = useState(0)

  function restart() {
    startNewChat(testStorageKey(token))
    setRun((n) => n + 1)
  }

  return (
    <section className="space-y-2 rounded-lg border border-gray-200 p-3" aria-labelledby="widget-test-title">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 basis-64">
          <h2 id="widget-test-title" className="text-sm font-medium text-gray-900">
            Test your chat
          </h2>
          <p className="text-[0.6875rem] text-gray-500">
            Ask it what a visitor would. Answers use your published articles and saved settings, and count
            toward your monthly AI usage. Testing never asks for an email.
          </p>
        </div>
        {hasKnowledge && (
          <Button size="sm" variant="secondary" onClick={restart}>
            Restart test chat
          </Button>
        )}
      </div>

      {hasKnowledge ? (
        <iframe
          key={run}
          src={`/widget/${token}?test=1`}
          title="Test your chat"
          referrerPolicy="same-origin"
          className="h-[32rem] max-h-[80dvh] w-full max-w-md rounded-lg border border-gray-200"
        />
      ) : (
        <p className="text-xs text-gray-700">
          There are no published articles ready to answer from yet.{' '}
          <Link href="/kb" className="font-medium text-brand-600 hover:underline">
            Add one in the Knowledge Base
          </Link>
          .
        </p>
      )}
    </section>
  )
}
