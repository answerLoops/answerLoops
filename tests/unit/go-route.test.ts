import { beforeEach, describe, expect, it, vi } from 'vitest'

// The daily email's workspace links: GET /go/<orgId>?to=<path>
// (app/go/[target]/route.ts, handled by lib/digest/open-link.ts).

const auth = vi.hoisted(() => vi.fn())
const unstable_update = vi.hoisted(() => vi.fn())
const isMember = vi.hoisted(() => vi.fn())
const recordPromptClick = vi.hoisted(() => vi.fn())

vi.mock('@/auth', () => ({ auth, unstable_update }))
vi.mock('@/lib/db/queries/members', () => ({ isMember }))
vi.mock('@/lib/db/queries/self-host-prompts', () => ({ recordPromptClick }))
vi.mock('@/lib/site', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/site')>()),
  appOrigin: () => 'https://app.example',
}))

beforeEach(() => {
  vi.clearAllMocks()
  auth.mockResolvedValue({ user: { id: '5' }, orgId: 3 })
  unstable_update.mockResolvedValue(null)
  isMember.mockResolvedValue(true)
})

const get = async (target: string, to?: string): Promise<Response> => {
  const { GET } = await import('@/app/go/[target]/route')
  const query = to === undefined ? '' : `?to=${encodeURIComponent(to)}`
  return GET(new Request(`https://app.example/go/${target}${query}`), { params: Promise.resolve({ target }) })
}

const location = (res: Response): string | null => res.headers.get('location')

describe('GET /go/<orgId>', () => {
  it('sends a signed-out visitor to sign in, carrying the link to come back to', async () => {
    auth.mockResolvedValue(null)
    const res = await get('7', '/tickets?pastTarget=1')
    expect(res.status).toBeGreaterThanOrEqual(300)
    expect(res.status).toBeLessThan(400)
    const loc = new URL(location(res)!, 'https://app.example')
    expect(loc.pathname).toBe('/login')
    expect(loc.searchParams.get('callbackUrl')).toBe('/go/7?to=%2Ftickets%3FpastTarget%3D1')
    expect(isMember).not.toHaveBeenCalled()
    expect(unstable_update).not.toHaveBeenCalled()
  })

  it('switches a member to the linked workspace, then opens the page', async () => {
    const res = await get('7', '/tickets?pastTarget=1')
    expect(isMember).toHaveBeenCalledWith(5, 7)
    expect(unstable_update).toHaveBeenCalledWith({ orgId: 7 })
    expect(location(res)).toBe('/tickets?pastTarget=1')
  })

  it('switches before redirecting', async () => {
    const order: string[] = []
    unstable_update.mockImplementation(async () => {
      order.push('update')
      return null
    })
    const res = await get('7', '/kb?tab=canaries')
    order.push('redirect')
    expect(order).toEqual(['update', 'redirect'])
    expect(location(res)).toBe('/kb?tab=canaries')
  })

  it('does not switch when the session is already on the linked workspace', async () => {
    auth.mockResolvedValue({ user: { id: '5' }, orgId: 7 })
    const res = await get('7', '/leads')
    expect(unstable_update).not.toHaveBeenCalled()
    expect(location(res)).toBe('/leads')
  })

  it('shows the no-access page to someone who is not a member, without switching', async () => {
    isMember.mockResolvedValue(false)
    const res = await get('7', '/tickets')
    expect(location(res)).toBe('/no-access')
    expect(unstable_update).not.toHaveBeenCalled()
  })

  it('shows the no-access page for an org id of zero', async () => {
    const res = await get('0', '/tickets')
    expect(location(res)).toBe('/no-access')
    expect(isMember).not.toHaveBeenCalled()
    expect(unstable_update).not.toHaveBeenCalled()
  })

  it.each(['//example.com', 'https://example.com', '/\\example.com', '/%2F%2Fexample.com', '/.//example.com', '/api/team/members', '/settings', ''])(
    'opens the dashboard for a to of %j',
    async (to) => {
      const res = await get('7', to)
      expect(location(res)).toBe('/dashboard')
    }
  )

  it('opens the dashboard when there is no to', async () => {
    const res = await get('7')
    expect(location(res)).toBe('/dashboard')
  })

  it('is never cached', async () => {
    const res = await get('7', '/tickets')
    expect(res.headers.get('cache-control')).toBe('no-store')
  })
})

describe('openWorkspaceLink', () => {
  const open = async (orgIdParam: string, to = '/tickets'): Promise<Response> => {
    const { openWorkspaceLink } = await import('@/lib/digest/open-link')
    return openWorkspaceLink(new Request(`https://app.example/go/${orgIdParam}?to=${encodeURIComponent(to)}`), orgIdParam)
  }

  it.each(['abc', '-3', '1.5', '007', ' 7', '99999999999999999999'])('shows the no-access page for an org id of %j', async (orgIdParam) => {
    const res = await open(orgIdParam)
    expect(location(res)).toBe('/no-access')
    expect(isMember).not.toHaveBeenCalled()
    expect(unstable_update).not.toHaveBeenCalled()
  })
})

describe('the shared /go/<target> route', () => {
  it('still sends /go/star to its fixed destination', async () => {
    const res = await get('star')
    expect(location(res)).toMatch(/^https:\/\/github\.com\//)
    expect(isMember).not.toHaveBeenCalled()
  })

  it('still answers a target that is neither an ask nor a number with a 404', async () => {
    const res = await get('docs')
    expect(res.status).toBe(404)
    expect(isMember).not.toHaveBeenCalled()
  })
})
