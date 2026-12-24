import { describe, expect, it } from 'vitest'
import { testModeProblem } from '../../scripts/overage-test-mode'

// scripts/overage-test-mode.ts creates customers, subscriptions and invoices.
// It must only ever run against Stripe test mode and a local database.

const ok = {
  STRIPE_SECRET_KEY: 'sk_test_<test-key>',
  STRIPE_PRICE_PRO: '<pro-price-id>',
  STRIPE_PRICE_PRO_OVERAGE: '<overage-price-id>',
  DATABASE_URL: 'postgres://community:community@localhost:5432/community',
}

describe('overage test-mode script guard', () => {
  it('accepts a test key, both prices and a local database', () => {
    expect(testModeProblem(ok)).toBeNull()
    expect(testModeProblem({ ...ok, STRIPE_SECRET_KEY: 'rk_test_<restricted-test-key>' })).toBeNull()
    expect(testModeProblem({ ...ok, DATABASE_URL: 'postgres://u:p@127.0.0.1:5432/db' })).toBeNull()
  })

  it('refuses a live or missing key', () => {
    expect(testModeProblem({ ...ok, STRIPE_SECRET_KEY: 'sk_live_<live-key>' })).toMatch(/not a test-mode key/)
    expect(testModeProblem({ ...ok, STRIPE_SECRET_KEY: 'rk_live_<live-key>' })).toMatch(/not a test-mode key/)
    expect(testModeProblem({ ...ok, STRIPE_SECRET_KEY: undefined })).toMatch(/not set/)
  })

  it('refuses a remote or unparseable database', () => {
    expect(testModeProblem({ ...ok, DATABASE_URL: 'postgres://u:p@db.example.com:5432/prod' })).toMatch(/local database/)
    expect(testModeProblem({ ...ok, DATABASE_URL: 'not a url' })).toMatch(/not a valid/)
    expect(testModeProblem({ ...ok, DATABASE_URL: undefined })).toMatch(/not set/)
  })

  it('refuses when either price is missing', () => {
    expect(testModeProblem({ ...ok, STRIPE_PRICE_PRO: undefined })).toMatch(/STRIPE_PRICE_PRO is not set/)
    expect(testModeProblem({ ...ok, STRIPE_PRICE_PRO_OVERAGE: undefined })).toMatch(/STRIPE_PRICE_PRO_OVERAGE/)
  })
})
