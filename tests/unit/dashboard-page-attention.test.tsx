// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest'
import { render, within } from '@testing-library/react'

const h = vi.hoisted(() => ({
  getTicketStats: vi.fn(async () => ({
    total: 100, pastTarget: 2, pendingDrafts: 3, needsReview: 4,
  })),
  getUnseenActivityTickets: vi.fn(async (): Promise<{ tickets: never[]; total: number; snapshot?: string }> => ({ tickets: [], total: 0 })),
  hasPublishedArticles: vi.fn(async () => false),
  activityDisclosure: vi.fn(),
  milestonePrompt: vi.fn(),
  user: { name: 'Sam Lee' } as { id?: string; name: string },
}))

vi.mock('@/auth', () => ({ auth: async () => ({ orgId: 7, user: h.user }) }))
vi.mock('@/lib/db/queries/kb', () => ({ hasPublishedArticles: h.hasPublishedArticles }))
vi.mock('@/lib/db/queries/tickets', () => ({
  getTicketStats: h.getTicketStats,
  getUnseenActivityTickets: h.getUnseenActivityTickets,
}))
vi.mock('@/components/dashboard/activity-disclosure', () => ({
  ActivityDisclosure: (props: Record<string, unknown>) => {
    h.activityDisclosure(props)
    return null
  },
}))

vi.mock('@/components/dashboard/milestone-prompt', () => ({
  MilestonePrompt: () => {
    h.milestonePrompt()
    return <div data-testid="milestone-prompt" />
  },
}))

import DashboardPage from '@/app/(dashboard)/dashboard/page'
import { verifyActivitySnapshot } from '@/lib/tickets/activity-snapshot'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('AUTH_SECRET', '<test-auth-secret>')
  h.user = { name: 'Sam Lee' }
})
afterEach(() => vi.unstubAllEnvs())

describe('DashboardPage needs attention', () => {
  it('uses the workspace counts and only fetches five new-reply previews', async () => {
    const { getByRole, queryByText } = render(await DashboardPage())

    expect(h.getTicketStats).toHaveBeenCalledExactlyOnceWith(7)
    expect(h.getUnseenActivityTickets).toHaveBeenCalledExactlyOnceWith(7, 5)
    expect(getByRole('link', { name: 'View all tickets' })).toHaveAttribute('href', '/tickets')

    const attention = getByRole('region', { name: 'Needs attention' })
    expect(within(attention).getByRole('link', { name: '2 tickets past a reply or resolution target' })).toHaveAttribute('href', '/tickets?pastTarget=1')
    expect(within(attention).getByRole('link', { name: '3 AI drafts waiting for approval' })).toHaveAttribute('href', '/tickets?pendingDraft=1')
    expect(within(attention).getByRole('link', { name: '4 tickets flagged for human review' })).toHaveAttribute('href', '/tickets?needsReview=1')
    expect(queryByText('Resolved automatically')).toBeNull()
    expect(queryByText('Oldest open tickets')).toBeNull()
  })
})

describe('DashboardPage activity proof', () => {
  const snapshot = '2026-10-02T00:00:00.123456Z|10:12:10'

  async function renderedProps() {
    render(await DashboardPage())
    return h.activityDisclosure.mock.calls[0][0] as { snapshot?: string; proof?: string }
  }

  it('gives the panel a proof bound to the signed-in user and workspace', async () => {
    h.user = { id: '42', name: 'Sam Lee' }
    h.getUnseenActivityTickets.mockResolvedValue({ tickets: [], total: 3, snapshot })
    const props = await renderedProps()

    expect(props.snapshot).toBe(snapshot)
    expect(verifyActivitySnapshot(snapshot, props.proof!, 7, 42)).toBe(true)
    expect(verifyActivitySnapshot(snapshot, props.proof!, 7, 43)).toBe(false)
    expect(verifyActivitySnapshot(snapshot, props.proof!, 8, 42)).toBe(false)
  })

  it('gives the panel no proof when there is no signed-in user id', async () => {
    h.getUnseenActivityTickets.mockResolvedValue({ tickets: [], total: 3, snapshot })
    expect((await renderedProps()).proof).toBeUndefined()
  })

  it('gives the panel no proof when there is nothing to clear', async () => {
    h.user = { id: '42', name: 'Sam Lee' }
    h.getUnseenActivityTickets.mockResolvedValue({ tickets: [], total: 0 })
    expect((await renderedProps()).proof).toBeUndefined()
  })
})

describe('DashboardPage self-hosted prompt', () => {
  it('renders the milestone prompt slot on a self-hosted install', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', '')
    const { findByTestId } = render(await DashboardPage())
    expect(await findByTestId('milestone-prompt')).toBeTruthy()
    expect(h.milestonePrompt).toHaveBeenCalled()
  })

  it('never renders it on cloud', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    const { queryByTestId } = render(await DashboardPage())
    expect(queryByTestId('milestone-prompt')).toBeNull()
    expect(h.milestonePrompt).not.toHaveBeenCalled()
  })
})

describe('Getting started in an empty workspace', () => {
  it.each([
    [false, 'Open Knowledge Base', '/kb'],
    [true, 'Open AI Chat', '/ai-chat'],
  ])('guides an empty ticket queue with published articles=%s to the next step', async (hasKnowledge, label, href) => {
    h.getTicketStats.mockResolvedValueOnce({ total: 0, pastTarget: 0, pendingDrafts: 0, needsReview: 0 })
    h.getUnseenActivityTickets.mockResolvedValueOnce({ tickets: [], total: 0 })
    h.hasPublishedArticles.mockResolvedValueOnce(hasKnowledge)
    const { getByRole } = render(await DashboardPage())
    expect(h.hasPublishedArticles).toHaveBeenCalledExactlyOnceWith(7)
    expect(getByRole('link', { name: label })).toHaveAttribute('href', href)
    expect(getByRole('region', { name: 'Needs attention' })).toBeInTheDocument()
  })
})
