import Link from 'next/link'
import { Page } from '@/components/dashboard/page-shell'

/**
 * Where a daily email link lands when the person is not a member of the
 * workspace it names (lib/digest/open-link.ts). It shows nothing about that
 * workspace, only a way back to their own dashboard.
 */
export default function NoAccessPage() {
  return (
    <Page>
      <div className="rounded-2xl border border-slate-200 bg-white px-6 py-10 text-center sm:px-10">
        <h1 className="text-lg font-semibold text-slate-900">You don&apos;t have access to this workspace.</h1>
        <Link
          href="/dashboard"
          className="mt-6 inline-flex items-center justify-center rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700"
        >
          Go to your dashboard
        </Link>
      </div>
    </Page>
  )
}
