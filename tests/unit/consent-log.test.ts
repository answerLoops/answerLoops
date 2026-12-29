import { describe, it, expect, vi, beforeEach } from 'vitest'
import fs from 'fs'
import { NextRequest } from 'next/server'

const db = vi.hoisted(() => ({ recordConsent: vi.fn(async () => {}), ok: true, keys: [] as string[] }))
vi.mock('@/lib/db/queries/consent', () => ({ recordConsent: db.recordConsent }))
vi.mock('@/lib/ratelimit', () => ({
  rateLimitShared: vi.fn(async (key: string) => {
    db.keys.push(key)
    return { ok: db.ok }
  }),
}))

import { POST } from '@/app/api/consent/route'

const valid = { choice: 'accepted', consentId: '3f2b8c1e-9a4d-4e6b-8f10-2c7d5a9b1e43', noticeVersion: '2026-12-27' }
const post = (body: unknown) =>
  POST(
    new NextRequest('https://answerloops.com/api/consent', {
      method: 'POST',
      headers: { 'x-real-ip': '203.0.113.7' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  )

beforeEach(() => {
  db.recordConsent.mockClear()
  db.ok = true
  db.keys = []
})

describe('POST /api/consent', () => {
  it('stores only the three record fields', async () => {
    const res = await post({ ...valid, email: 'a@example.com', ip: '203.0.113.7' })
    expect(res.status).toBe(204)
    expect(db.recordConsent).toHaveBeenCalledWith(valid)
  })

  it('accepts a decline with no ID', async () => {
    expect((await post({ choice: 'declined', consentId: null, noticeVersion: '2026-12-27' })).status).toBe(204)
  })

  it.each([
    ['not json', 'nope'],
    ['null', 'null'],
    ['unknown choice', { ...valid, choice: 'maybe' }],
    ['free text as ID', { ...valid, consentId: 'a@example.com' }],
    ['free text as version', { ...valid, noticeVersion: 'x'.repeat(50) }],
  ])('rejects %s', async (_name, body) => {
    expect((await post(body)).status).toBe(400)
    expect(db.recordConsent).not.toHaveBeenCalled()
  })

  it('limits repeat callers without keeping their address', async () => {
    db.ok = false
    expect((await post(valid)).status).toBe(429)
    expect(db.keys[0]).not.toContain('203.0.113.7')
    expect(db.recordConsent).not.toHaveBeenCalled()
  })

  it('is reachable without signing in', () => {
    expect(fs.readFileSync('auth.ts', 'utf-8')).toMatch(/PUBLIC_PATHS = \[[^\]]*'\/api\/consent'/)
  })
})
