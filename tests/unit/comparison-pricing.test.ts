import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'
import {
  OUR_PER_SEAT_ANSWER,
  OUR_PRICING_MODEL,
} from '@/lib/marketing/comparison-pricing'

const { standard, pro } = PLANS
const VS_DIR = join(process.cwd(), 'app', 'vs')
const vsPages = readdirSync(VS_DIR, { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .map((d) => ({ slug: d.name, source: readFileSync(join(VS_DIR, d.name, 'page.tsx'), 'utf-8') }))

describe('comparison page pricing copy', () => {
  it('states both plan prices and allowances from PLANS', () => {
    for (const text of [OUR_PRICING_MODEL]) {
      expect(text).toContain(formatPrice(standard.priceMonthly))
      expect(text).toContain(formatPrice(pro.priceMonthly))
      expect(text).toContain((standard.deflectionsPerMonth ?? 0).toLocaleString('en-US'))
      expect(text).toContain((pro.deflectionsPerMonth ?? 0).toLocaleString('en-US'))
    }
    expect(OUR_PER_SEAT_ANSWER).toContain(formatPrice(standard.priceMonthly))
  })

  it('says what happens past each allowance instead of calling the plans flat', () => {
    for (const text of [OUR_PRICING_MODEL, OUR_PER_SEAT_ANSWER]) {
      expect(text).not.toMatch(/\bflat\b/i)
      expect(text).toContain(
        standard.overageRatePer100Cents === null
          ? 'Standard pauses at its limit'
          : `Standard bills ${formatPrice(standard.overageRatePer100Cents)} per 100 replies`,
      )
      expect(text).toContain(
        pro.overageRatePer100Cents === null
          ? 'Pro pauses at its limit'
          : `Pro bills ${formatPrice(pro.overageRatePer100Cents)} per 100 replies`,
      )
    }
  })

  it('finds every comparison page', () => {
    expect(vsPages.length).toBeGreaterThanOrEqual(10)
  })

  it.each(vsPages)('/vs/$slug uses the shared pricing row and never calls our pricing flat', ({ source }) => {
    expect(source).toContain('us: OUR_PRICING_MODEL')
    expect(source).not.toMatch(/\bflat\b/i)
  })
})
