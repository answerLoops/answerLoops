import { defineConfig, devices } from '@playwright/test'
import path from 'path'
import { randomBytes } from 'crypto'

// The e2e server is a production build, which refuses a short or placeholder
// auth secret, so the suite generates a real random one for each run. `??=`
// keeps one value for the whole run: Playwright re-evaluates this file in its
// worker processes, which inherit the value the main process set.
process.env.E2E_AUTH_SECRET ??= randomBytes(32).toString('hex')
process.env.E2E_GITHUB_WEBHOOK_SECRET ??= randomBytes(32).toString('hex')

const hostedSignup = process.env.E2E_HOSTED_SIGNUP === '1'

process.env.MOCK_EXTERNALS = hostedSignup ? '0' : '1'
process.env.AUTH_SECRET = process.env.E2E_AUTH_SECRET
process.env.BOT_SECRET = 'test-bot-secret'

const PORT = hostedSignup ? 3101 : 3100
const BASE_URL = `http://localhost:${PORT}`

export const STORAGE_STATE = path.join(__dirname, 'e2e', '.tmp', 'state.json')

// Never fall back to an ambient DATABASE_URL here — e2e's global-setup truncates
// and reseeds whatever database it resolves to, so silently inheriting a value
// meant for prod debugging or another branch would be destructive, not just wrong.
// If you need a non-default e2e database, set TEST_DATABASE_URL explicitly.
function resolveTestDatabaseUrl(): string {
  const defaultDatabase = hostedSignup ? 'community_hosted_signup_test' : 'community_test'
  const url = process.env.TEST_DATABASE_URL ?? `postgres://community:community@localhost:5432/${defaultDatabase}`

  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(
      `E2E DATABASE_URL "${url}" doesn't look like a local test database (expected host localhost/127.0.0.1 and a database name containing "test"). Set TEST_DATABASE_URL explicitly if you need something else.`
    )
  }

  const host = parsed.hostname
  const database = parsed.pathname.replace(/^\//, '')
  const isLocalHost = host === 'localhost' || host === '127.0.0.1'
  const looksLikeTestDb = database.toLowerCase().includes('test')

  if (!isLocalHost || !looksLikeTestDb) {
    throw new Error(
      `E2E DATABASE_URL "${url}" doesn't look like a local test database (expected host localhost/127.0.0.1 and a database name containing "test"). Set TEST_DATABASE_URL explicitly if you need something else.`
    )
  }

  return url
}

export const TEST_ENV = {
  DATABASE_URL: resolveTestDatabaseUrl(),
  // The live-update stream LISTENs on DIRECT_DATABASE_URL when it is set
  // (lib/db/direct-url.ts). Left unpinned, a developer's real .env value would
  // leak into the spawned server and it would LISTEN on that database while
  // every write lands in the test one — live updates silently never arrive.
  DIRECT_DATABASE_URL: resolveTestDatabaseUrl(),
  // Pinned for the same reason AUTH_SECRET/BOT_SECRET are pinned below: Next
  // only fills a var from .env when it's not already in the spawned process's
  // env, so leaving this unset lets a developer's real .env (DEPLOYMENT_MODE=
  // cloud, a live Stripe key) leak into the webServer process. That flips
  // auth.ts's product-access gate on for every non-exempt route, and since
  // global-setup.ts seeds no `subscriptions` row, the whole suite gets
  // redirected to /checkout/start-trial instead of testing the app.
  DEPLOYMENT_MODE: 'self-hosted',
  // Lets e2e/widget.spec.ts set each request's client address with
  // cf-connecting-ip, which a self-hosted production server only reads when
  // the operator opts in (lib/http/client-ip.ts).
  TRUST_CLOUDFLARE_IP_HEADER: 'true',
  // The feedback board is off unless enabled (see lib/product-feedback/enabled.ts);
  // product-feedback.spec.ts exercises it.
  FEEDBACK_WIDGET_ENABLED: '1',
  MOCK_EXTERNALS: '1',
  // The webServer runs a production build, where mock mode is otherwise refused
  // (lib/mock-mode.ts). This opts the e2e server in explicitly.
  MOCK_EXTERNALS_E2E: '1',
  BOT_SECRET: 'test-bot-secret',
  AUTH_SECRET: process.env.E2E_AUTH_SECRET,
  GITHUB_WEBHOOK_SECRET: process.env.E2E_GITHUB_WEBHOOK_SECRET,
  AUTH_URL: BASE_URL,
  // The login page only offers a sign-in method whose credentials are set, so
  // the e2e server needs a configured one for the button to render. Never used
  // to sign in: the specs authenticate with a minted session cookie.
  AUTH_GOOGLE_ID: '<e2e-google-client-id>',
  AUTH_GOOGLE_SECRET: '<e2e-google-client-secret>',
  OPENAI_API_KEY: 'test-openai-key',
  VAPID_PUBLIC_KEY: 'BL_test_vapid_public_key',
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: 'BL_test_vapid_public_key',
  VAPID_PRIVATE_KEY: 'test_vapid_private_key',
  VAPID_SUBJECT: 'mailto:test@example.com',
}

// Make DATABASE_URL available to globalSetup (same process as config)
process.env.DATABASE_URL = TEST_ENV.DATABASE_URL

export default defineConfig({
  testDir: './e2e',
  ...(hostedSignup
    ? { testMatch: '**/hosted-signup.spec.ts' }
    : { testIgnore: '**/hosted-signup.spec.ts', globalSetup: './e2e/global-setup.ts' }),
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: BASE_URL,
    ...(hostedSignup ? {} : { storageState: STORAGE_STATE }),
    trace: 'on-first-retry',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    // Use the package build so prebuild generates the docs source on a fresh checkout.
    command: `pnpm build && ${hostedSignup
      ? `node --require ./e2e/fixtures/hosted-signup-fetch.cjs node_modules/next/dist/bin/next start -p ${PORT}`
      : `pnpm exec next start -p ${PORT}`}`,
    url: hostedSignup ? `${BASE_URL}/api/health` : BASE_URL,
    // One limit covers the whole startup: a full `next build`, then `next
    // start` booting and running migrations from instrumentation.ts. On a cold
    // CI runner the build alone has taken most of 180s, and the same commit
    // has both passed and timed out there, so the old limit left no margin.
    timeout: 420_000,
    // Piped, not ignored (the default), so the build's own output and timings
    // land in the test log. A timeout then shows where the time went instead
    // of only that it ran out.
    stdout: 'pipe',
    stderr: 'pipe',
    reuseExistingServer: !hostedSignup && !process.env.CI,
    env: hostedSignup ? {
      ...TEST_ENV,
      APP_URL: BASE_URL,
      AUTH_COOKIE_DOMAIN: '',
      AUTH_GOOGLE_ID: '',
      AUTH_GOOGLE_SECRET: '',
      AUTH_GITHUB_ID: '<test-github-client-id>',
      AUTH_GITHUB_SECRET: '<test-github-client-secret>',
      DEPLOYMENT_MODE: 'cloud',
      MOCK_EXTERNALS: '0',
      MOCK_EXTERNALS_E2E: '0',
      STRIPE_SECRET_KEY: '<test-stripe-key>',
      OPENAI_API_KEY: '<test-openai-key>',
      OPENAI_BASE_URL: 'https://api.openai.com/v1',
      RESEND_API_KEY: '',
      PLATFORM_AI_TRIAL_CHAT_BUDGET_USD: '1',
      PLATFORM_AI_TRIAL_EMBEDDING_BUDGET_USD: '1',
      // This suite intentionally leaves the retired per-trial reply setting empty.
      TRIAL_AI_REPLY_LIMIT: '',
    } : TEST_ENV,
  },
})
