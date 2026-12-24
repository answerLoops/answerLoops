import { describe, expect, it } from 'vitest'
import {
  MAX_CANARY_NOTE_CHARS,
  MAX_CANARY_PHRASES,
  MAX_CANARY_PHRASE_CHARS,
  MAX_CANARY_QUESTION_CHARS,
  canarySummaryLine,
  containsPhrase,
  judgeCanary,
  nextDriftState,
  normalizeForMatch,
  pinnableQuestion,
  validateCanaryInput,
  type CanaryDriftState,
  type CanaryRunSummary,
} from '@/lib/kb/canary'

describe('normalizeForMatch', () => {
  it('lower-cases, strips punctuation and symbols, and collapses whitespace', () => {
    expect(normalizeForMatch('  14-Day   REFUNDS!  ')).toBe('14 day refunds')
    expect(normalizeForMatch('$5/month (billed yearly)')).toBe('5 month billed yearly')
  })

  it('applies compatibility normalisation so full-width text matches', () => {
    expect(normalizeForMatch('１４ days')).toBe('14 days')
  })
})

describe('containsPhrase', () => {
  it('matches whole words regardless of case and punctuation', () => {
    expect(containsPhrase('Refunds arrive within 14 Days.', '14 days')).toBe(true)
    expect(containsPhrase('14-days', '14 days')).toBe(true)
  })

  it('does not match inside a longer word or number', () => {
    expect(containsPhrase('It takes 114 days', '14 days')).toBe(false)
    expect(containsPhrase('a 14-day window', '14 days')).toBe(false)
    expect(containsPhrase('preorders open', 'order')).toBe(false)
  })

  it('never matches an empty or punctuation-only phrase', () => {
    expect(containsPhrase('anything', '')).toBe(false)
    expect(containsPhrase('anything', '!!!')).toBe(false)
  })
})

describe('judgeCanary', () => {
  const material = [
    { articleId: 1, text: 'Refunds\nRefunds are processed within 14 days.' },
    { articleId: 2, text: 'Old policy\nWe used to allow 30 days.' },
  ]

  it('passes when every required phrase is present and nothing ruled out is', () => {
    expect(judgeCanary(material.slice(0, 1), ['14 days'], ['30 days'])).toEqual({ outcome: 'pass', missing: [], stale: [] })
  })

  it('accepts required phrases spread across different articles', () => {
    expect(judgeCanary(material, ['14 days', 'old policy'], []).outcome).toBe('pass')
  })

  it('lists each missing phrase', () => {
    const r = judgeCanary(material, ['14 days', 'store credit', 'receipt'], [])
    expect(r.outcome).toBe('fail')
    expect(r.missing).toEqual(['store credit', 'receipt'])
  })

  it('names the article that still holds a ruled-out phrase', () => {
    const r = judgeCanary(material, ['14 days'], ['30 days'])
    expect(r.outcome).toBe('fail')
    expect(r.missing).toEqual([])
    expect(r.stale).toEqual([{ phrase: '30 days', articleId: 2 }])
  })

  it('fails with every required phrase missing when retrieval returned nothing', () => {
    const r = judgeCanary([], ['14 days'], ['30 days'])
    expect(r).toEqual({ outcome: 'fail', missing: ['14 days'], stale: [] })
  })

  it('does not join two articles into a phrase that neither holds', () => {
    const split = [
      { articleId: 1, text: 'ends with 14' },
      { articleId: 2, text: 'days start here' },
    ]
    expect(judgeCanary(split, ['14 days'], []).outcome).toBe('fail')
  })
})

describe('validateCanaryInput', () => {
  const base = { question: 'How long do refunds take?', mustInclude: ['14 days'] }

  it('returns the cleaned canary', () => {
    const r = validateCanaryInput({
      question: '  How long   do refunds take? ',
      mustInclude: [' 14 days ', '', '14 Days', 'receipt'],
      mustNotInclude: ['30 days', '30-days'],
      note: '  changed in March ',
    })
    expect(r).toEqual({
      ok: true,
      value: {
        question: 'How long do refunds take?',
        mustInclude: ['14 days', 'receipt'],
        mustNotInclude: ['30 days'],
        note: 'changed in March',
      },
    })
  })

  it('stores an empty note as null and treats a missing must-not list as empty', () => {
    const r = validateCanaryInput({ ...base, note: '   ' })
    expect(r).toEqual({ ok: true, value: { ...base, mustNotInclude: [], note: null } })
  })

  it('requires a question', () => {
    expect(validateCanaryInput({ ...base, question: '   ' })).toMatchObject({ ok: false })
    expect(validateCanaryInput({ ...base, question: 42 })).toMatchObject({ ok: false })
  })

  it('caps the question length', () => {
    expect(validateCanaryInput({ ...base, question: 'q'.repeat(MAX_CANARY_QUESTION_CHARS) }).ok).toBe(true)
    expect(validateCanaryInput({ ...base, question: 'q'.repeat(MAX_CANARY_QUESTION_CHARS + 1) }).ok).toBe(false)
  })

  it('requires at least one must-include phrase that is not blank', () => {
    expect(validateCanaryInput({ ...base, mustInclude: [] })).toEqual({ ok: false, error: 'Add at least one phrase the answer must include.' })
    expect(validateCanaryInput({ ...base, mustInclude: ['  ', '!!'] }).ok).toBe(false)
  })

  it('rejects a phrase list that is not a list of strings', () => {
    expect(validateCanaryInput({ ...base, mustInclude: '14 days' }).ok).toBe(false)
    expect(validateCanaryInput({ ...base, mustNotInclude: [1] }).ok).toBe(false)
  })

  it('caps phrase length and phrase count', () => {
    expect(validateCanaryInput({ ...base, mustInclude: ['p'.repeat(MAX_CANARY_PHRASE_CHARS + 1)] }).ok).toBe(false)
    const many = Array.from({ length: MAX_CANARY_PHRASES + 1 }, (_, i) => `phrase ${i}`)
    expect(validateCanaryInput({ ...base, mustInclude: many }).ok).toBe(false)
    expect(validateCanaryInput({ ...base, mustInclude: many.slice(0, MAX_CANARY_PHRASES) }).ok).toBe(true)
  })

  it('rejects a phrase that is both required and ruled out, even written differently', () => {
    const r = validateCanaryInput({ ...base, mustNotInclude: ['14-Days'] })
    expect(r).toEqual({ ok: false, error: `"14-Days" can't be both required and ruled out.` })
  })

  it('caps the note length', () => {
    expect(validateCanaryInput({ ...base, note: 'n'.repeat(MAX_CANARY_NOTE_CHARS + 1) }).ok).toBe(false)
  })
})

describe('canarySummaryLine', () => {
  const summary = (over: Partial<CanaryRunSummary>): CanaryRunSummary => ({
    runId: 1,
    status: 'completed',
    total: 4,
    passed: 4,
    failed: 0,
    errored: 0,
    reason: null,
    ...over,
  })

  it('says nothing when there was no run or no canaries', () => {
    expect(canarySummaryLine(null)).toBeNull()
    expect(canarySummaryLine(summary({ total: 0, passed: 0 }))).toBeNull()
  })

  it('reports a clean run', () => {
    expect(canarySummaryLine(summary({}))).toBe('4 of 4 canary questions pass')
    expect(canarySummaryLine(summary({ total: 1, passed: 1 }))).toBe('1 of 1 canary question passes')
  })

  it('counts failures and errors together and points at the tab', () => {
    expect(canarySummaryLine(summary({ passed: 2, failed: 1, errored: 1 }))).toBe(
      '2 of 4 canary questions fail. See Knowledge Base → Canary questions'
    )
    expect(canarySummaryLine(summary({ passed: 3, failed: 1 }))).toBe(
      '1 of 4 canary questions fails. See Knowledge Base → Canary questions'
    )
  })

  it('explains a skipped run and a run that did not finish', () => {
    expect(canarySummaryLine(summary({ status: 'skipped', passed: 0, reason: 'no AI provider' }))).toBe(
      'Canary questions were not checked: no AI provider'
    )
    expect(canarySummaryLine(summary({ status: 'failed', passed: 0 }))).toBe('Canary questions could not be checked this time.')
  })
})

describe('nextDriftState', () => {
  const states: CanaryDriftState[] = ['new', 'passing', 'alerted']
  const outcomes = ['pass', 'fail', 'error'] as const

  // Every state x outcome x automatic combination, spelled out so a change to
  // any one rule fails exactly one row.
  const table: [CanaryDriftState, (typeof outcomes)[number], boolean, CanaryDriftState, boolean][] = [
    ['new', 'pass', true, 'passing', false],
    ['new', 'pass', false, 'passing', false],
    ['new', 'fail', true, 'new', false],
    ['new', 'fail', false, 'new', false],
    ['new', 'error', true, 'new', false],
    ['new', 'error', false, 'new', false],
    ['passing', 'pass', true, 'passing', false],
    ['passing', 'pass', false, 'passing', false],
    ['passing', 'fail', true, 'alerted', true],
    ['passing', 'fail', false, 'passing', false],
    ['passing', 'error', true, 'passing', false],
    ['passing', 'error', false, 'passing', false],
    ['alerted', 'pass', true, 'passing', false],
    ['alerted', 'pass', false, 'passing', false],
    ['alerted', 'fail', true, 'alerted', false],
    ['alerted', 'fail', false, 'alerted', false],
    ['alerted', 'error', true, 'alerted', false],
    ['alerted', 'error', false, 'alerted', false],
  ]

  it('covers every combination exactly once', () => {
    expect(table).toHaveLength(states.length * outcomes.length * 2)
    const keys = new Set(table.map(([s, o, a]) => `${s}/${o}/${a}`))
    expect(keys.size).toBe(table.length)
  })

  for (const [state, outcome, automatic, next, alert] of table) {
    it(`${state} + ${outcome} (${automatic ? 'automatic' : 'manual'}) -> ${next}${alert ? ', alerts' : ''}`, () => {
      expect(nextDriftState(state, outcome, automatic)).toEqual({ state: next, alert })
    })
  }

  it('alerts only for a failure after a pass on an automatic check', () => {
    const alerting = table.filter(([, , , , alert]) => alert)
    expect(alerting).toEqual([['passing', 'fail', true, 'alerted', true]])
  })

  it('raises one alert per drift: a second automatic failure says nothing until it passes again', () => {
    let s: CanaryDriftState = 'passing'
    const alerts: boolean[] = []
    for (const outcome of ['fail', 'fail', 'error', 'fail', 'pass', 'fail'] as const) {
      const next = nextDriftState(s, outcome, true)
      alerts.push(next.alert)
      s = next.state
    }
    expect(alerts).toEqual([true, false, false, false, false, true])
    expect(s).toBe('alerted')
  })

  it('a manual check that fails leaves the canary armed for the next automatic one', () => {
    const manual = nextDriftState('passing', 'fail', false)
    expect(manual).toEqual({ state: 'passing', alert: false })
    expect(nextDriftState(manual.state, 'fail', true)).toEqual({ state: 'alerted', alert: true })
  })
})

describe('pinnableQuestion', () => {
  it.each([
    ['How long do refunds take?', 'How long do refunds take?'],
    ['refund-policy › How long do refunds take?', 'How long do refunds take?'],
    ['docs › Billing › Can I pay yearly?', 'Can I pay yearly?'],
    ['  spaced  ›  out heading  ', 'out heading'],
    ['A › ', 'A ›'],
    ['Pricing>Pro', 'Pricing>Pro'],
  ])('%j becomes %j', (title, question) => {
    expect(pinnableQuestion(title)).toBe(question)
  })
})
