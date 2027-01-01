import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mintRenderToken, mintTestRenderToken, verifyRenderToken, verifyTestRenderToken } from '@/lib/widget/render-token'
import { testStorageKey, startNewChat, VISITOR_ID_STORAGE_KEY } from '@/lib/widget/transcript'

const W = 'a'.repeat(48)
const IP = '203.0.113.9'

beforeEach(() => vi.stubEnv('AUTH_SECRET', '<test-auth-secret>'))

describe('test render tokens', () => {
  it('are accepted only where test tokens are asked for', () => {
    const test = mintTestRenderToken(W, IP)
    expect(verifyTestRenderToken(test, W, IP)).toBe(true)
    // The lead, flag and lead-signal routes use this one, so they refuse it.
    expect(verifyRenderToken(test, W, IP)).toBe(false)
  })

  it('cannot be stood in for by a visitor token', () => {
    expect(verifyTestRenderToken(mintRenderToken(W, IP), W, IP)).toBe(false)
  })

  it('keep the test conversation apart in the browser', () => {
    expect(testStorageKey(W)).not.toBe(W)
  })
})

describe('restarting a test chat', () => {
  it("leaves the visitor's own id alone", () => {
    const store = new Map([[VISITOR_ID_STORAGE_KEY, 'visitor']])
    vi.stubGlobal('window', {
      localStorage: { setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    })
    startNewChat(testStorageKey(W))
    expect(store.get(VISITOR_ID_STORAGE_KEY)).toBe('visitor')
    expect(store.get('al_test_visitor_id')).toBeTruthy()
    vi.unstubAllGlobals()
  })
})
