import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Server-side decisions for the self-hosted prompts
// (lib/self-host-prompts/server.ts), the dismiss action
// (lib/actions/self-host-prompt.ts) and the tracked links
// (app/go/[target]/route.ts).

type State = { snoozedAt: Date | null; dismissedAt: Date | null; clickedAt: Date | null; lastMoment: string | null }
const q = vi.hoisted(() => ({
  countApprovedAIAnswers: vi.fn(async (_orgId: number) => 1),
  countAIAnsweredQuestions: vi.fn(async (_orgId: number) => 1),
  getPromptStates: vi.fn(async (_userId: number): Promise<{ star: unknown; feedback: unknown }> => ({ star: null, feedback: null })),
  markMomentShown: vi.fn(async (_userId: number, _moment: string) => {}),
  dismissPrompt: vi.fn(async (_userId: number, _moment: string, _kind: string) => {}),
  recordPromptClick: vi.fn(async (_userId: number | null, _moment: string) => {}),
}))
const requireOrgAccess = vi.hoisted(() => vi.fn())
const auth = vi.hoisted(() => vi.fn())

vi.mock('@/lib/db/queries/self-host-prompts', () => q)
vi.mock('@/lib/auth/org', () => ({ requireOrgAccess }))
vi.mock('@/auth', () => ({ auth }))

const owner = { userId: 7, orgId: 3, role: 'owner' as const }
const st = (o: Partial<State> = {}): State => ({ snoozedAt: null, dismissedAt: null, clickedAt: null, lastMoment: null, ...o })

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('DEPLOYMENT_MODE', '')
  q.countApprovedAIAnswers.mockResolvedValue(1)
  q.countAIAnsweredQuestions.mockResolvedValue(1)
  q.getPromptStates.mockResolvedValue({ star: null, feedback: null })
  q.dismissPrompt.mockResolvedValue(undefined)
  q.recordPromptClick.mockResolvedValue(undefined)
  requireOrgAccess.mockResolvedValue({ ok: true, orgId: 3, userId: 7, role: 'owner', userName: null })
  auth.mockResolvedValue({ user: { id: '7' }, orgId: 3 })
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('firstAnswerPrompt', () => {
  const run = async (viewer = owner) => (await import('@/lib/self-host-prompts/server')).firstAnswerPrompt(viewer)

  it("returns 'first_answer' on a self-hosted install for the org's first approved answer, and records it as shown", async () => {
    expect(await run()).toBe('first_answer')
    expect(q.markMomentShown).toHaveBeenCalledWith(7, 'first_answer')
  })

  it('returns nothing on cloud, without reading any prompt state', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    expect(await run()).toBeNull()
    expect(q.countApprovedAIAnswers).not.toHaveBeenCalled()
    expect(q.getPromptStates).not.toHaveBeenCalled()
  })

  it('returns nothing for a member, and works for an admin', async () => {
    expect(await run({ ...owner, role: 'member' as never })).toBeNull()
    expect(q.markMomentShown).not.toHaveBeenCalled()
    expect(await run({ ...owner, role: 'admin' as never })).toBe('first_answer')
  })

  it('returns nothing when it is not the first approved answer', async () => {
    q.countApprovedAIAnswers.mockResolvedValue(2)
    expect(await run()).toBeNull()
    q.countApprovedAIAnswers.mockResolvedValue(0)
    expect(await run()).toBeNull()
  })

  it('leaves an org already at 25 answered questions to the dashboard card', async () => {
    q.countAIAnsweredQuestions.mockResolvedValue(25)
    expect(await run()).toBeNull()
    q.countAIAnsweredQuestions.mockResolvedValue(24)
    expect(await run()).toBe('first_answer')
  })

  it("respects the person's answers to the star ask", async () => {
    for (const star of [st({ dismissedAt: new Date() }), st({ clickedAt: new Date() }), st({ snoozedAt: new Date() })]) {
      q.getPromptStates.mockResolvedValue({ star, feedback: null })
      expect(await run()).toBeNull()
    }
    expect(q.markMomentShown).not.toHaveBeenCalled()
  })

  it('is not silenced by an answer to the feedback ask', async () => {
    q.getPromptStates.mockResolvedValue({ star: null, feedback: st({ dismissedAt: new Date(), lastMoment: 'milestone_50' }) })
    expect(await run()).toBe('first_answer')
  })

  it('treats a database failure as no prompt', async () => {
    q.countApprovedAIAnswers.mockRejectedValue(new Error('db down'))
    expect(await run()).toBeNull()
  })
})

describe('milestonePrompt', () => {
  const run = async (viewer = owner) => (await import('@/lib/self-host-prompts/server')).milestonePrompt(viewer)

  it('shows nothing below 25 answered questions, without reading prompt state', async () => {
    q.countAIAnsweredQuestions.mockResolvedValue(24)
    expect(await run()).toBeNull()
    expect(q.getPromptStates).not.toHaveBeenCalled()
  })

  it('shows the star card at 25 and the feedback card at 50', async () => {
    q.countAIAnsweredQuestions.mockResolvedValue(25)
    expect(await run()).toEqual({ moment: 'milestone_25', answered: 25 })
    q.countAIAnsweredQuestions.mockResolvedValue(50)
    expect(await run()).toEqual({ moment: 'milestone_50', answered: 50 })
  })

  it('does not record a card as shown just for rendering it', async () => {
    q.countAIAnsweredQuestions.mockResolvedValue(30)
    await run()
    expect(q.markMomentShown).not.toHaveBeenCalled()
  })

  it('falls back to the star card when the feedback card was answered, and shows nothing once both are', async () => {
    q.countAIAnsweredQuestions.mockResolvedValue(80)
    q.getPromptStates.mockResolvedValue({ star: null, feedback: st({ snoozedAt: new Date(), lastMoment: 'milestone_50' }) })
    expect(await run()).toEqual({ moment: 'milestone_25', answered: 80 })
    q.getPromptStates.mockResolvedValue({
      star: st({ clickedAt: new Date(), lastMoment: 'milestone_25' }),
      feedback: st({ snoozedAt: new Date(), lastMoment: 'milestone_50' }),
    })
    expect(await run()).toBeNull()
  })

  it('offers feedback to someone who already starred', async () => {
    q.countAIAnsweredQuestions.mockResolvedValue(55)
    q.getPromptStates.mockResolvedValue({ star: st({ clickedAt: new Date(), lastMoment: 'milestone_25' }), feedback: null })
    expect(await run()).toEqual({ moment: 'milestone_50', answered: 55 })
  })

  it('shows nothing on cloud or to a member', async () => {
    q.countAIAnsweredQuestions.mockResolvedValue(5000)
    expect(await run({ ...owner, role: 'member' as never })).toBeNull()
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    expect(await run()).toBeNull()
    expect(q.countAIAnsweredQuestions).not.toHaveBeenCalled()
  })

  it('treats a database failure as no card', async () => {
    q.countAIAnsweredQuestions.mockRejectedValue(new Error('db down'))
    expect(await run()).toBeNull()
  })
})

describe('dismissPromptAction', () => {
  const run = async (moment: string, kind: 'snooze' | 'forever') =>
    (await import('@/lib/actions/self-host-prompt')).dismissPromptAction(moment, kind)

  it('records "Not now" and "Don\'t ask again" for the signed-in owner or admin', async () => {
    expect(await run('milestone_25', 'snooze')).toEqual({ ok: true })
    expect(q.dismissPrompt).toHaveBeenLastCalledWith(7, 'milestone_25', 'snooze')
    expect(await run('milestone_50', 'forever')).toEqual({ ok: true })
    expect(q.dismissPrompt).toHaveBeenLastCalledWith(7, 'milestone_50', 'forever')
    expect(requireOrgAccess).toHaveBeenCalledWith(['owner', 'admin'])
  })

  it('refuses an unknown moment or kind', async () => {
    expect(await run('milestone_100', 'snooze')).toEqual({ ok: false, error: 'Invalid input' })
    expect(await run('first_answer', 'later' as never)).toEqual({ ok: false, error: 'Invalid input' })
    expect(q.dismissPrompt).not.toHaveBeenCalled()
  })

  it('refuses without access', async () => {
    requireOrgAccess.mockResolvedValue({ ok: false, error: 'Unauthorized' })
    expect(await run('first_answer', 'snooze')).toEqual({ ok: false, error: 'Unauthorized' })
    expect(q.dismissPrompt).not.toHaveBeenCalled()
  })

  it('does nothing on cloud', async () => {
    vi.stubEnv('DEPLOYMENT_MODE', 'cloud')
    expect((await run('first_answer', 'snooze')).ok).toBe(false)
    expect(requireOrgAccess).not.toHaveBeenCalled()
  })
})

describe('GET /go/[target]', () => {
  const get = async (target: string, query: string) => {
    const { GET } = await import('@/app/go/[target]/route')
    return GET(new Request(`https://app.example/go/${target}${query}`), { params: Promise.resolve({ target }) })
  }
  const REPO = 'https://github.com/answerLoops/answerLoops'
  const FEEDBACK = `${REPO}/discussions/new?category=ideas-feedback`

  it('/go/star records the click for the signed-in person and redirects to the repository', async () => {
    const res = await get('star', '?m=milestone_25')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(REPO)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(q.recordPromptClick).toHaveBeenCalledWith(7, 'milestone_25')
  })

  it('/go/feedback records the click and redirects to a new Ideas & Feedback discussion', async () => {
    const res = await get('feedback', '?m=milestone_50')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(FEEDBACK)
    expect(q.recordPromptClick).toHaveBeenCalledWith(7, 'milestone_50')
  })

  it('counts without a person when there is no session', async () => {
    auth.mockResolvedValue(null)
    await get('star', '?m=first_answer')
    expect(q.recordPromptClick).toHaveBeenCalledWith(null, 'first_answer')
  })

  it.each([
    ['star', '', 'no moment'],
    ['star', '?m=sidebar', 'a moment not on the allowlist'],
    ['star', '?m=https://evil.example', 'a URL'],
    ['star', '?m=first_answer%00', 'a near-miss'],
    ['star', '?m=milestone_50', "the other ask's moment"],
    ['feedback', '?m=milestone_25', "the other ask's moment"],
  ])('/go/%s%s redirects to its fixed URL without counting (%s)', async (target, query) => {
    const res = await get(target, query)
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(target === 'star' ? REPO : FEEDBACK)
    expect(q.recordPromptClick).not.toHaveBeenCalled()
  })

  it.each(['docs', 'https:', 'Star', '..', ''])('answers an unknown target %j with a 404 and no redirect', async (target) => {
    const res = await get(target, '?m=first_answer')
    expect(res.status).toBe(404)
    expect(res.headers.get('location')).toBeNull()
    expect(q.recordPromptClick).not.toHaveBeenCalled()
  })

  it('ignores any other parameter that looks like a destination', async () => {
    const res = await get('feedback', '?m=milestone_50&next=https://evil.example&url=//evil.example&redirect=/x')
    expect(res.headers.get('location')).toBe(FEEDBACK)
  })

  it('still redirects when recording fails', async () => {
    q.recordPromptClick.mockRejectedValue(new Error('db down'))
    const res = await get('star', '?m=milestone_25')
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(REPO)
  })
})
