// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

// The dashboard's milestone card (components/dashboard/milestone-prompt.tsx):
// a server component that renders nothing on cloud, nothing without access,
// nothing when the person is not eligible, and otherwise the chosen card. The
// live star count is fetched for the star card only.

const m = vi.hoisted(() => ({
  requireOrgAccess: vi.fn(),
  milestonePrompt: vi.fn(),
  getStarCount: vi.fn(),
}))
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess: m.requireOrgAccess }))
vi.mock('@/lib/self-host-prompts/server', () => ({ milestonePrompt: m.milestonePrompt }))
vi.mock('@/lib/self-host-prompts/star-count', () => ({ getStarCount: m.getStarCount }))
vi.mock('@/lib/actions/self-host-prompt', () => ({ dismissPromptAction: vi.fn() }))

import { MilestonePrompt } from '@/components/dashboard/milestone-prompt'

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('DEPLOYMENT_MODE', '')
  m.requireOrgAccess.mockResolvedValue({ ok: true, orgId: 3, userId: 7, role: 'owner', userName: null })
  m.milestonePrompt.mockResolvedValue({ moment: 'milestone_25', answered: 30 })
  m.getStarCount.mockResolvedValue(812)
})
afterEach(() => vi.unstubAllEnvs())

describe('MilestonePrompt', () => {
  it('renders the star card with the star count for an eligible owner on a self-hosted install', async () => {
    render((await MilestonePrompt())!)
    expect(screen.getByText('25 questions answered by AI')).toBeTruthy()
    expect(screen.getByRole('link', { name: /star on github/i }).textContent).toContain('812 stars')
    expect(m.milestonePrompt).toHaveBeenCalledWith({ userId: 7, orgId: 3, role: 'owner' })
  })

  it('renders the star card without a count when GitHub cannot be reached', async () => {
    m.getStarCount.mockResolvedValue(null)
    render((await MilestonePrompt())!)
    expect(screen.getByRole('link', { name: /star on github/i }).textContent).not.toMatch(/\d/)
  })

  it('renders the feedback card at 50 without fetching the star count', async () => {
    m.milestonePrompt.mockResolvedValue({ moment: 'milestone_50', answered: 50 })
    render((await MilestonePrompt())!)
    expect(screen.getByRole('link', { name: 'Share feedback' }).getAttribute('href')).toBe('/go/feedback?m=milestone_50')
    expect(m.getStarCount).not.toHaveBeenCalled()
  })

  it('renders nothing on cloud, and never fetches the count there', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    expect(await MilestonePrompt()).toBeNull()
    expect(m.requireOrgAccess).not.toHaveBeenCalled()
    expect(m.getStarCount).not.toHaveBeenCalled()
  })

  it('renders nothing without access', async () => {
    m.requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect(await MilestonePrompt()).toBeNull()
    expect(m.getStarCount).not.toHaveBeenCalled()
  })

  it('renders nothing, and fetches no count, when the person is not eligible', async () => {
    m.milestonePrompt.mockResolvedValue(null)
    expect(await MilestonePrompt()).toBeNull()
    expect(m.getStarCount).not.toHaveBeenCalled()
  })
})
