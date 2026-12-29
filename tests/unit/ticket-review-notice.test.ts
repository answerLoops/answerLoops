import { describe, expect, it } from 'vitest'
import { reviewNoticeFor } from '@/lib/tickets/review-notice'

// The line under "needs human review" on a ticket's confidence card. It tells
// staff why nothing reached the customer.
describe('reviewNoticeFor', () => {
  it('explains the toggle for a Circle ticket like any other platform', () => {
    const notice = reviewNoticeFor({
      sourcePlatform: 'circle',
      autoDeflected: false,
      sourceIntegration: { auto_deflect_enabled: 0 },
    })
    expect(notice).toBe(
      'Automatic replies is off for circle — nothing was sent to the customer. Approve and send the draft below, or reply manually.'
    )
  })

  it('says nothing for a Circle ticket once its integration is disconnected', () => {
    expect(reviewNoticeFor({ sourcePlatform: 'circle', autoDeflected: false, sourceIntegration: null })).toBeNull()
  })

  it('explains the toggle for a platform whose Automatic Deflections is off', () => {
    const notice = reviewNoticeFor({
      sourcePlatform: 'slack',
      autoDeflected: false,
      sourceIntegration: { auto_deflect_enabled: 0 },
    })
    expect(notice).toBe(
      'Automatic replies is off for slack — nothing was sent to the customer. Approve and send the draft below, or reply manually.'
    )
  })

  it('says nothing when the toggle is on, since the low score alone explains the hold', () => {
    expect(
      reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: false, sourceIntegration: { auto_deflect_enabled: 1 } })
    ).toBeNull()
  })

  it('says nothing for a ticket with no integration row', () => {
    expect(reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: false, sourceIntegration: null })).toBeNull()
  })

  it('says nothing once the answer was sent automatically', () => {
    expect(
      reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: true, sourceIntegration: { auto_deflect_enabled: 0 } })
    ).toBeNull()
  })

  it('asks for a language check when the reviewer could not confirm the language, whatever the toggle says', () => {
    for (const auto_deflect_enabled of [0, 1]) {
      const notice = reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: false, heldReason: 'language_unconfirmed', sourceIntegration: { auto_deflect_enabled } })
      expect(notice).toMatch(/could not confirm that this draft is in the customer's language/)
      expect(notice).toMatch(/The draft was not sent to the customer/)
    }
  })

  describe('held while a canary question was failing', () => {
    const CANARY = 'This answer was held because a canary question was failing when it was written, and your workspace holds automatic replies while one fails. Nothing was sent to the customer. Check Knowledge Base → Answer checks, then approve and send the draft below, or reply manually.'

    it('explains the canary hold when the channel had Automatic Deflections on', () => {
      expect(
        reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: false, heldReason: 'canary_failing', sourceIntegration: { auto_deflect_enabled: 1 } })
      ).toBe(CANARY)
    })

    it('explains the canary hold for GitHub, which has no integration row', () => {
      expect(reviewNoticeFor({ sourcePlatform: 'github', autoDeflected: false, heldReason: 'canary_failing', sourceIntegration: null })).toBe(CANARY)
    })

    it('prefers the canary reason over the toggle line when both could apply', () => {
      expect(
        reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: false, heldReason: 'canary_failing', sourceIntegration: { auto_deflect_enabled: 0 } })
      ).toBe(CANARY)
    })

    it('says nothing once the answer was actually sent', () => {
      expect(
        reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: true, heldReason: 'canary_failing', sourceIntegration: { auto_deflect_enabled: 1 } })
      ).toBeNull()
    })

    it('falls back to the old behaviour when no reason was recorded', () => {
      for (const heldReason of [null, undefined]) {
        expect(
          reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: false, heldReason, sourceIntegration: { auto_deflect_enabled: 1 } })
        ).toBeNull()
      }
    })
  })

  describe('held because the answer used repository code', () => {
    const REPO = 'This answer used code from your connected repositories, so it waits for review instead of being sent automatically. Nothing was sent to the customer. Approve and send the draft below, or reply manually.'

    it('explains the hold when the channel had Automatic Deflections on', () => {
      expect(
        reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: false, heldReason: 'repo_grounded', sourceIntegration: { auto_deflect_enabled: 1 } })
      ).toBe(REPO)
    })

    it('explains the hold for GitHub, which has no integration row', () => {
      expect(reviewNoticeFor({ sourcePlatform: 'github', autoDeflected: false, heldReason: 'repo_grounded', sourceIntegration: null })).toBe(REPO)
    })

    it('says nothing once the answer was actually sent', () => {
      expect(
        reviewNoticeFor({ sourcePlatform: 'slack', autoDeflected: true, heldReason: 'repo_grounded', sourceIntegration: { auto_deflect_enabled: 1 } })
      ).toBeNull()
    })
  })
})

describe('an automatic answer the channel never confirmed', () => {
  it('asks for a look at the conversation, although it was sent automatically and whatever the toggle says now', () => {
    for (const sourceIntegration of [null, { auto_deflect_enabled: 0 }, { auto_deflect_enabled: 1 }]) {
      expect(reviewNoticeFor({ sourcePlatform: 'discord', autoDeflected: true, heldReason: 'send_unconfirmed', sourceIntegration })).toBe(
        'This answer was sent automatically, but the channel did not confirm it, so it may not have been posted. Check the conversation before you send anything else.'
      )
    }
  })
})
