import { describe, it, expect, vi, beforeEach } from 'vitest'
import { MAX_CANARIES_PER_ORG } from '@/lib/kb/canary'

// The canary question API: /api/kb/canaries (GET for anyone in the workspace,
// POST for owners and admins), /api/kb/canaries/[id] (PATCH and DELETE for
// owners and admins) and /api/kb/canaries/run (on-demand run, owners and
// admins, rate limited). The access helper applies the real role rule.

type Role = 'owner' | 'admin' | 'member' | null

const h = vi.hoisted(() => ({
  role: 'member' as Role,
  listCanariesWithResults: vi.fn(),
  getCanaryArticleTitles: vi.fn(),
  createCanaryWithinCap: vi.fn(),
  updateCanary: vi.fn(),
  deleteCanary: vi.fn(),
  runCanaries: vi.fn(),
  rateLimitShared: vi.fn(),
  getCanaryHoldSetting: vi.fn(),
  setCanaryHoldSetting: vi.fn(),
}))

vi.mock('@/lib/auth/org', () => ({
  requireOrgAccess: vi.fn(async (roles?: string[]) => {
    if (!h.role) return { ok: false, error: 'Unauthorized' }
    if (roles && !roles.includes(h.role)) return { ok: false, error: 'You do not have permission to do that.' }
    return { ok: true, orgId: 7, userId: 3, role: h.role }
  }),
}))
vi.mock('@/lib/db/queries/kb-canaries', () => ({
  listCanariesWithResults: h.listCanariesWithResults,
  getCanaryArticleTitles: h.getCanaryArticleTitles,
  getCanaryHoldSetting: h.getCanaryHoldSetting,
  setCanaryHoldSetting: h.setCanaryHoldSetting,
  createCanaryWithinCap: h.createCanaryWithinCap,
  updateCanary: h.updateCanary,
  deleteCanary: h.deleteCanary,
}))
vi.mock('@/lib/kb/canary-runner', () => ({ runCanaries: h.runCanaries }))
vi.mock('@/lib/ratelimit', () => ({ rateLimitShared: h.rateLimitShared }))
vi.mock('@/lib/logger', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }))

const url = 'https://app.test/api/kb/canaries'
const json = (method: string, body: unknown) =>
  new Request(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
const ctx = (id: string) => ({ params: Promise.resolve({ id }) })

const collection = () => import('@/app/api/kb/canaries/route')
const item = () => import('@/app/api/kb/canaries/[id]/route')
const runRoute = () => import('@/app/api/kb/canaries/run/route')
const settingsRoute = () => import('@/app/api/kb/canaries/settings/route')

const validBody = { question: 'How long do refunds take?', mustInclude: ['14 days'], mustNotInclude: ['30 days'], note: null }
const row = {
  id: 5,
  question: 'How long do refunds take?',
  mustInclude: ['14 days'],
  mustNotInclude: ['30 days'],
  note: null,
  createdAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
}

beforeEach(() => {
  vi.clearAllMocks()
  h.role = 'member'
  h.listCanariesWithResults.mockResolvedValue({ canaries: [], latestRun: null })
  h.getCanaryArticleTitles.mockResolvedValue({})
  h.createCanaryWithinCap.mockResolvedValue({ ok: true, canary: row })
  h.updateCanary.mockResolvedValue(row)
  h.deleteCanary.mockResolvedValue(true)
  h.rateLimitShared.mockResolvedValue({ ok: true })
  h.getCanaryHoldSetting.mockResolvedValue(false)
  h.setCanaryHoldSetting.mockResolvedValue(undefined)
  h.runCanaries.mockResolvedValue({ runId: 1, status: 'completed', total: 1, passed: 1, failed: 0, errored: 0, reason: null })
})

describe('GET /api/kb/canaries', () => {
  it('lets a member read the canaries, without the right to change them', async () => {
    h.role = 'member'
    const res = await (await collection()).GET(new Request(url))
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toMatchObject({ canaries: [], latestRun: null, articles: {}, limit: MAX_CANARIES_PER_ORG, canManage: false })
    expect(h.listCanariesWithResults).toHaveBeenCalledWith(7)
  })

  for (const role of ['owner', 'admin'] as const) {
    it(`tells an ${role} they can change them`, async () => {
      h.role = role
      const body = await (await (await collection()).GET(new Request(url))).json()
      expect(body.canManage).toBe(true)
    })
  }

  it('answers 401 to a caller with no workspace', async () => {
    h.role = null
    const res = await (await collection()).GET(new Request(url))
    expect(res.status).toBe(401)
    expect(h.listCanariesWithResults).not.toHaveBeenCalled()
  })

  it('looks up titles for every article a result points at, in this workspace', async () => {
    h.listCanariesWithResults.mockResolvedValue({
      latestRun: null,
      canaries: [
        { ...row, lastResult: { runId: 1, outcome: 'fail', missing: [], stale: [{ phrase: '30 days', articleId: 12 }], articleIds: [10, 11], checkedAt: 'x', editedSince: false } },
        { ...row, id: 6, lastResult: null },
      ],
    })
    h.getCanaryArticleTitles.mockResolvedValue({ 10: 'Refunds' })
    const body = await (await (await collection()).GET(new Request(url))).json()
    expect(h.getCanaryArticleTitles).toHaveBeenCalledWith(7, [10, 11, 12])
    expect(body.articles).toEqual({ 10: 'Refunds' })
  })

  it('answers 500 without detail when loading fails', async () => {
    h.listCanariesWithResults.mockRejectedValue(new Error('relation kb_canary_questions does not exist'))
    const res = await (await collection()).GET(new Request(url))
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
  })
})

describe('POST /api/kb/canaries', () => {
  it('refuses a member and creates nothing', async () => {
    h.role = 'member'
    const res = await (await collection()).POST(json('POST', validBody))
    expect(res.status).toBe(403)
    expect(h.createCanaryWithinCap).not.toHaveBeenCalled()
  })

  for (const role of ['owner', 'admin'] as const) {
    it(`lets an ${role} add one, recorded as theirs`, async () => {
      h.role = role
      const res = await (await collection()).POST(json('POST', validBody))
      expect(res.status).toBe(201)
      expect(await res.json()).toEqual({ canary: row })
      expect(h.createCanaryWithinCap).toHaveBeenCalledWith(
        7,
        { question: 'How long do refunds take?', mustInclude: ['14 days'], mustNotInclude: ['30 days'], note: null },
        3
      )
    })
  }

  it('answers 400 with the validation message for a bad body', async () => {
    h.role = 'owner'
    const res = await (await collection()).POST(json('POST', { question: '', mustInclude: [], mustNotInclude: [] }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Type the question the way a customer would ask it.' })
    expect(h.createCanaryWithinCap).not.toHaveBeenCalled()
  })

  it('answers 400 for a body that is not JSON', async () => {
    h.role = 'owner'
    const req = new Request(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' })
    const res = await (await collection()).POST(req)
    expect(res.status).toBe(400)
    expect(h.createCanaryWithinCap).not.toHaveBeenCalled()
  })

  it('answers 409 with the cap message once the workspace is full', async () => {
    h.role = 'owner'
    h.createCanaryWithinCap.mockResolvedValue({ ok: false, reason: 'cap' })
    const res = await (await collection()).POST(json('POST', validBody))
    expect(res.status).toBe(409)
    expect(await res.json()).toEqual({
      error: `A workspace can have up to ${MAX_CANARIES_PER_ORG} canary questions. Delete one to add another.`,
    })
  })
})

describe('PATCH /api/kb/canaries/[id]', () => {
  it('refuses a member and changes nothing', async () => {
    h.role = 'member'
    const res = await (await item()).PATCH(json('PATCH', validBody), ctx('5'))
    expect(res.status).toBe(403)
    expect(h.updateCanary).not.toHaveBeenCalled()
  })

  it('lets an owner replace a canary in their workspace', async () => {
    h.role = 'owner'
    const res = await (await item()).PATCH(json('PATCH', validBody), ctx('5'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ canary: row })
    expect(h.updateCanary).toHaveBeenCalledWith(7, 5, expect.objectContaining({ question: 'How long do refunds take?' }))
  })

  for (const bad of ['abc', '0', '-3', '1.5', '']) {
    it(`answers 404 for the id "${bad}" without touching the database`, async () => {
      h.role = 'admin'
      const res = await (await item()).PATCH(json('PATCH', validBody), ctx(bad))
      expect(res.status).toBe(404)
      expect(h.updateCanary).not.toHaveBeenCalled()
    })
  }

  it('answers 404 for a canary in another workspace', async () => {
    h.role = 'owner'
    h.updateCanary.mockResolvedValue(null)
    const res = await (await item()).PATCH(json('PATCH', validBody), ctx('99'))
    expect(res.status).toBe(404)
    expect(h.updateCanary).toHaveBeenCalledWith(7, 99, expect.anything())
  })

  it('answers 400 with the validation message for a bad body', async () => {
    h.role = 'owner'
    const res = await (await item()).PATCH(json('PATCH', { question: 'Refunds?', mustInclude: [] }), ctx('5'))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'Add at least one phrase the answer must include.' })
    expect(h.updateCanary).not.toHaveBeenCalled()
  })
})

describe('DELETE /api/kb/canaries/[id]', () => {
  it('refuses a member and deletes nothing', async () => {
    h.role = 'member'
    const res = await (await item()).DELETE(new Request(url, { method: 'DELETE' }), ctx('5'))
    expect(res.status).toBe(403)
    expect(h.deleteCanary).not.toHaveBeenCalled()
  })

  it('lets an admin delete a canary in their workspace', async () => {
    h.role = 'admin'
    const res = await (await item()).DELETE(new Request(url, { method: 'DELETE' }), ctx('5'))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ok: true })
    expect(h.deleteCanary).toHaveBeenCalledWith(7, 5)
  })

  it('answers 404 for an invalid id', async () => {
    h.role = 'owner'
    const res = await (await item()).DELETE(new Request(url, { method: 'DELETE' }), ctx('nope'))
    expect(res.status).toBe(404)
    expect(h.deleteCanary).not.toHaveBeenCalled()
  })

  it('answers 404 for a canary in another workspace', async () => {
    h.role = 'owner'
    h.deleteCanary.mockResolvedValue(false)
    const res = await (await item()).DELETE(new Request(url, { method: 'DELETE' }), ctx('99'))
    expect(res.status).toBe(404)
    expect(h.deleteCanary).toHaveBeenCalledWith(7, 99)
  })
})

describe('POST /api/kb/canaries/run', () => {
  const post = async () => (await runRoute()).POST(new Request(`${url}/run`, { method: 'POST' }))

  it('refuses a member and runs nothing', async () => {
    h.role = 'member'
    const res = await post()
    expect(res.status).toBe(403)
    expect(h.rateLimitShared).not.toHaveBeenCalled()
    expect(h.runCanaries).not.toHaveBeenCalled()
  })

  it('runs the workspace canaries for an owner, as a manual run they started', async () => {
    h.role = 'owner'
    const res = await post()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({
      ran: true,
      summary: { runId: 1, status: 'completed', total: 1, passed: 1, failed: 0, errored: 0, reason: null },
    })
    expect(h.runCanaries).toHaveBeenCalledWith(7, { trigger: 'manual', startedBy: 3 })
  })

  it('paces on-demand runs per workspace: 10 an hour', async () => {
    h.role = 'admin'
    await post()
    expect(h.rateLimitShared).toHaveBeenCalledWith('kb-canary-run:7', 10, 60 * 60_000)
  })

  it('answers 429 and runs nothing once the limit is reached', async () => {
    h.role = 'owner'
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 5 * 60_000 + 1 })
    const res = await post()
    expect(res.status).toBe(429)
    expect((await res.json()).error).toBe('Canary questions were checked several times recently. Try again in 6 minutes.')
    expect(h.runCanaries).not.toHaveBeenCalled()
  })

  it('says "1 minute" when the wait is short', async () => {
    h.role = 'owner'
    h.rateLimitShared.mockResolvedValue({ ok: false, retryAfterMs: 10_000 })
    const res = await post()
    expect((await res.json()).error).toMatch(/Try again in 1 minute\.$/)
  })

  it('reports ran: false when another run is already going or there are no canaries', async () => {
    h.role = 'owner'
    h.runCanaries.mockResolvedValue(null)
    const res = await post()
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ ran: false })
  })
})

describe('GET /api/kb/canaries — reply hold and pin', () => {
  const get = async (query = '') => (await collection()).GET(new Request(`${url}${query}`))

  it('returns the workspace hold setting to anyone who can read', async () => {
    h.role = 'member'
    h.getCanaryHoldSetting.mockResolvedValue(true)
    const body = await (await get()).json()
    expect(body.holdAutoReplies).toBe(true)
    expect(h.getCanaryHoldSetting).toHaveBeenCalledWith(7)
  })

  it('reports the hold as off when it is off', async () => {
    h.role = 'owner'
    expect((await (await get()).json()).holdAutoReplies).toBe(false)
  })

  for (const role of ['owner', 'admin'] as const) {
    it(`returns the pinned article's question to an ${role}, looked up in this workspace`, async () => {
      h.role = role
      h.getCanaryArticleTitles.mockImplementation(async (_org: number, ids: number[]) => (ids.includes(42) ? { 42: 'How long do refunds take?' } : {}))
      const body = await (await get('?pin=42')).json()
      expect(body.pinQuestion).toBe('How long do refunds take?')
      expect(h.getCanaryArticleTitles).toHaveBeenCalledWith(7, [42])
    })
  }

  it("drops an imported article's page or file name from the pinned question", async () => {
    h.role = 'owner'
    h.getCanaryArticleTitles.mockResolvedValue({ 42: 'refund-policy › How long do refunds take?' })
    const body = await (await get('?pin=42')).json()
    expect(body.pinQuestion).toBe('How long do refunds take?')
  })

  it('returns null for an article that is not in this workspace', async () => {
    h.role = 'owner'
    h.getCanaryArticleTitles.mockResolvedValue({})
    const res = await get('?pin=999')
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body).toHaveProperty('pinQuestion', null)
    expect(h.getCanaryArticleTitles).toHaveBeenCalledWith(7, [999])
  })

  it('never looks the article up for a member, and leaves pinQuestion out', async () => {
    h.role = 'member'
    h.getCanaryArticleTitles.mockResolvedValue({ 42: 'secret' })
    const body = await (await get('?pin=42')).json()
    expect(body).not.toHaveProperty('pinQuestion')
    expect(h.getCanaryArticleTitles).not.toHaveBeenCalledWith(7, [42])
  })

  it('leaves pinQuestion out without ?pin', async () => {
    h.role = 'owner'
    const body = await (await get()).json()
    expect(body).not.toHaveProperty('pinQuestion')
    expect(h.getCanaryArticleTitles).toHaveBeenCalledTimes(1)
  })

  for (const bad of ['abc', '0', '-3', '1.5', '']) {
    it(`ignores the pin id "${bad}"`, async () => {
      h.role = 'owner'
      const body = await (await get(`?pin=${bad}`)).json()
      expect(body).not.toHaveProperty('pinQuestion')
      expect(h.getCanaryArticleTitles).toHaveBeenCalledTimes(1)
    })
  }
})

describe('PATCH /api/kb/canaries/settings', () => {
  const patch = async (body: unknown) => (await settingsRoute()).PATCH(json('PATCH', body))

  it('answers 401 to a caller with no workspace and saves nothing', async () => {
    h.role = null
    const res = await patch({ holdAutoReplies: true })
    expect(res.status).toBe(401)
    expect(h.setCanaryHoldSetting).not.toHaveBeenCalled()
  })

  it('refuses a member and saves nothing', async () => {
    h.role = 'member'
    const res = await patch({ holdAutoReplies: true })
    expect(res.status).toBe(403)
    expect(h.setCanaryHoldSetting).not.toHaveBeenCalled()
  })

  for (const role of ['owner', 'admin'] as const) {
    for (const on of [true, false]) {
      it(`lets an ${role} turn the hold ${on ? 'on' : 'off'} for their workspace`, async () => {
        h.role = role
        const res = await patch({ holdAutoReplies: on })
        expect(res.status).toBe(200)
        expect(await res.json()).toEqual({ holdAutoReplies: on })
        expect(h.setCanaryHoldSetting).toHaveBeenCalledExactlyOnceWith(7, on)
      })
    }
  }

  for (const bad of [{}, { holdAutoReplies: 'true' }, { holdAutoReplies: 1 }, { holdAutoReplies: null }, null, [], 'true']) {
    it(`answers 400 for the body ${JSON.stringify(bad)} and saves nothing`, async () => {
      h.role = 'owner'
      const res = await patch(bad)
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: 'Send holdAutoReplies as true or false.' })
      expect(h.setCanaryHoldSetting).not.toHaveBeenCalled()
    })
  }

  it('answers 400 for a body that is not JSON', async () => {
    h.role = 'owner'
    const res = await (await settingsRoute()).PATCH(new Request(url, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{nope' }))
    expect(res.status).toBe(400)
    expect(h.setCanaryHoldSetting).not.toHaveBeenCalled()
  })

  it('answers 500 without detail when saving fails', async () => {
    h.role = 'owner'
    h.setCanaryHoldSetting.mockRejectedValue(new Error('column canary_holds_auto_replies does not exist'))
    const res = await patch({ holdAutoReplies: true })
    expect(res.status).toBe(500)
    expect(await res.json()).toEqual({ error: 'Internal server error' })
  })
})
