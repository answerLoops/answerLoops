import { redirect } from 'next/navigation'
import { Logo } from '@/components/logo'
import { unsubscribeByToken } from '@/lib/db/queries/newsletter'

export const dynamic = 'force-dynamic'

// Unsubscribe tokens are 32 random bytes, hex-encoded.
const TOKEN_RE = /^[0-9a-f]{64}$/

async function unsubscribe(formData: FormData) {
  'use server'
  const token = formData.get('token')
  const result = typeof token === 'string' && TOKEN_RE.test(token) ? await unsubscribeByToken(token) : null
  redirect(result ? '/unsubscribe?status=done' : '/unsubscribe?status=invalid')
}

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string; status?: string }>
}) {
  const { token, status } = await searchParams

  // Following the emailed link only shows a button: unsubscribing is a POST the
  // recipient performs, the same as confirming a signup.
  const view: 'ready' | 'done' | 'invalid' =
    status === 'done' ? 'done' : status !== 'invalid' && token && TOKEN_RE.test(token) ? 'ready' : 'invalid'

  return (
    <div className="flex min-h-screen items-center justify-center relative overflow-hidden px-4">
      <div className="absolute inset-0 bg-gradient-to-br from-gray-50 via-brand-50 to-brand-100/60" />
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,_rgba(37,99,235,0.12),_transparent_55%)]" />
      <div className="relative w-full max-w-md">
        <div className="rounded-2xl border border-border bg-surface/95 backdrop-blur-sm px-8 py-10 shadow-xl shadow-brand-900/5">
          <div className="mb-6 flex justify-center">
            <Logo width={120} />
          </div>
          {view === 'ready' && (
            <>
              <h1 className="text-center text-lg font-semibold text-ink-900">Unsubscribe from the newsletter?</h1>
              <p className="mt-3 text-center text-sm text-ink-500">
                Press the button and you won&apos;t get any more answerLoops newsletter emails.
              </p>
              <form action={unsubscribe} className="mt-6 flex justify-center">
                <input type="hidden" name="token" value={token} />
                <button
                  type="submit"
                  className="min-h-11 rounded-lg bg-brand-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-brand-700"
                >
                  Unsubscribe
                </button>
              </form>
            </>
          )}
          {view === 'done' && (
            <>
              <h1 className="text-center text-lg font-semibold text-ink-900">You&apos;re unsubscribed</h1>
              <p className="mt-3 text-center text-sm text-ink-500">
                You won&apos;t get any more answerLoops newsletter emails.
              </p>
            </>
          )}
          {view === 'invalid' && (
            <>
              <h1 className="text-center text-lg font-semibold text-ink-900">That link isn&apos;t valid</h1>
              <p className="mt-3 text-center text-sm text-ink-500">
                This unsubscribe link has expired or was already used. If you&apos;re still
                getting emails you don&apos;t want, reach out to{' '}
                <a href="mailto:support@answerloops.com" className="underline">
                  support@answerloops.com
                </a>
                .
              </p>
            </>
          )}
        </div>
      </div>
    </div>
  )
}
