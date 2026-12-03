// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// Opening an unsubscribe link shows a button; the unsubscribe itself is the
// POST the recipient makes by pressing it.

const h = vi.hoisted(() => ({ unsubscribeByToken: vi.fn() }))

vi.mock('@/lib/db/queries/newsletter', () => ({ unsubscribeByToken: h.unsubscribeByToken }))
vi.mock('next/navigation', () => ({ redirect: vi.fn() }))
vi.mock('@/components/logo', () => ({ Logo: () => null }))

import UnsubscribePage from '@/app/unsubscribe/page'

const TOKEN = 'a'.repeat(64)
const show = async (params: { token?: string; status?: string }) => render(await UnsubscribePage({ searchParams: Promise.resolve(params) }))

beforeEach(() => {
  vi.clearAllMocks()
})

describe('unsubscribe page', () => {
  it('opening the link shows a button and changes nothing', async () => {
    await show({ token: TOKEN })
    expect(screen.getByRole('button', { name: 'Unsubscribe' })).toBeInTheDocument()
    expect((document.querySelector('input[name="token"]') as HTMLInputElement).value).toBe(TOKEN)
    expect(h.unsubscribeByToken).not.toHaveBeenCalled()
  })

  it('shows the done message after the button is pressed', async () => {
    await show({ status: 'done' })
    expect(screen.getByRole('heading', { name: "You're unsubscribed" })).toBeInTheDocument()
    expect(h.unsubscribeByToken).not.toHaveBeenCalled()
  })

  it('says the link is not valid for a missing or malformed token', async () => {
    for (const params of [{}, { token: 'short' }, { token: 'Z'.repeat(64) }, { token: TOKEN, status: 'invalid' }]) {
      const { unmount } = await show(params)
      expect(screen.getByRole('heading', { name: "That link isn't valid" })).toBeInTheDocument()
      expect(screen.queryByRole('button')).toBeNull()
      unmount()
    }
    expect(h.unsubscribeByToken).not.toHaveBeenCalled()
  })
})
