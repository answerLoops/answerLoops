import { describe, expect, it } from 'vitest'
import fixture from '../fixtures/account-access/messages.json'
import type { TriageResult } from '@/types'

const CATEGORIES: TriageResult['category'][] = ['bug', 'feature_request', 'documentation', 'how_to', 'general_question']

// A benchmark run is only as good as its labels: a duplicate, a missing label or a
// category triage can't return would skew the numbers without failing anything.
describe('account-access messages', () => {
  const { messages } = fixture

  it('labels every message once', () => {
    expect(messages.map((m) => m.id)).toEqual(messages.map((_, i) => i + 1))
    expect(new Set(messages.map((m) => m.message)).size).toBe(messages.length)
    for (const m of messages) {
      expect(CATEGORIES, `#${m.id}`).toContain(m.category)
      expect(typeof m.accountAccessFloor, `#${m.id}`).toBe('boolean')
    }
  })

  it('holds messages on both sides of the floor', () => {
    const groups = (floor: boolean) => new Set(messages.filter((m) => m.accountAccessFloor === floor).map((m) => m.group))
    expect(groups(true)).toContain('reported_lockout')
    expect(groups(false)).toContain('sign_in_question')
    // Wording alone can't separate these: each group has both labels.
    for (const g of ['embedded_instructions', 'edge_case']) {
      expect(groups(true)).toContain(g)
      expect(groups(false)).toContain(g)
    }
  })
})
