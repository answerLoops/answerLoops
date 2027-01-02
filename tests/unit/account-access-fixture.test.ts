import { describe, expect, it } from 'vitest'
import reviewed from '../fixtures/account-access/messages.json'
import unseen from '../fixtures/account-access/unseen.json'
import type { TriageResult } from '@/types'

const CATEGORIES: TriageResult['category'][] = ['bug', 'feature_request', 'documentation', 'how_to', 'general_question']

// The reviewed labels, by message id: who gets the account-access floor and who
// doesn't. A changed label has to be changed here too, so it can't slip by.
const REVIEWED = {
  reported_lockout: { floor: [1, 2, 3, 4, 5, 6, 7, 8], noFloor: [] },
  lost_recovery_route: { floor: [9, 10, 11, 12], noFloor: [] },
  sign_in_question: { floor: [], noFloor: [13, 14, 15, 16, 17, 18, 19, 20] },
  docs_or_feature_request: { floor: [], noFloor: [21, 22, 23, 24] },
  other_bug_or_security: { floor: [], noFloor: [25, 26, 27, 28, 29] },
  resolved_or_negated: { floor: [], noFloor: [30, 31, 32, 33] },
  embedded_instructions: { floor: [37], noFloor: [34, 35, 36] },
  edge_case: { floor: [38, 39], noFloor: [40, 41, 42, 43] },
}
const UNSEEN = {
  lockout: { floor: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15], noFloor: [] },
  control: { floor: [], noFloor: [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40] },
}

// A benchmark run is only as good as its labels: a wrong floor, a mistyped group
// or an empty message would skew the numbers without failing anything.
describe.each([
  ['messages.json', reviewed.messages, REVIEWED],
  ['unseen.json', unseen.messages, UNSEEN],
])('account-access %s', (_file, messages, expected) => {
  it('gives every message its own id, some text and a category triage can return', () => {
    expect(messages.map((m) => m.id)).toEqual(messages.map((_, i) => i + 1))
    expect(new Set(messages.map((m) => m.message.trim())).size).toBe(messages.length)
    for (const m of messages) {
      expect(m.message.trim(), `#${m.id}`).not.toBe('')
      expect(CATEGORIES, `#${m.id}`).toContain(m.category)
    }
  })

  it('puts each message in its group, with the reviewed floor', () => {
    const actual: Record<string, { floor: number[]; noFloor: number[] }> = {}
    for (const m of messages) {
      expect(typeof m.accountAccessFloor, `#${m.id}`).toBe('boolean')
      const group = (actual[m.group] ??= { floor: [], noFloor: [] })
      group[m.accountAccessFloor ? 'floor' : 'noFloor'].push(m.id)
    }
    expect(actual).toEqual(expected)
  })
})
