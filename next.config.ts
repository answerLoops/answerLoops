import type { NextConfig } from "next";
import { createMDX } from "fumadocs-mdx/next";
import { withSentryConfig } from "@sentry/nextjs/config";
import docsNav from "./docs/docs.json" with { type: "json" };
import { MARKETING_PAGE_PATHS } from "./lib/marketing/website-paths";

const isDev = process.env.NODE_ENV !== 'production'

// Allows Cloudflare Web Analytics when CLOUDFLARE_WEB_ANALYTICS=true.
// Read when the config loads, so set it where the build runs.
const cloudflareAnalytics = process.env.CLOUDFLARE_WEB_ANALYTICS === 'true'

// Allows website analytics to report when a PostHog key is set. Read when the
// config loads, like the flag above. Only the ingestion origin is needed: the
// client loads no remote scripts.
const posthogOrigin = process.env.NEXT_PUBLIC_POSTHOG_KEY
  ? new URL(process.env.NEXT_PUBLIC_POSTHOG_HOST || 'https://us.i.posthog.com').origin
  : ''

// Resource policy for every route except the embeddable widget. Stripe is the
// only third-party origin the browser talks to (embedded Checkout). Next's
// inline bootstrap scripts and React inline styles need 'unsafe-inline'
// because pages are cached at the edge and cannot carry a per-request nonce.
// No form-action: OAuth sign-in posts a form to this origin and redirects to
// the provider, and form-action also constrains that redirect. Dev adds eval
// and websockets for hot reload only.
//
// frame-src names 'self' as well as Stripe so the chat assistant can open its
// panel: public/widget.js loads /widget/<token> in an iframe on our own pages.
// That is the only same-origin page that can be framed, because every other
// route sends frame-ancestors 'none' (below), so allowing same-origin frames
// here widens nothing else.
const resourcePolicy = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''} https://js.stripe.com https://*.js.stripe.com${cloudflareAnalytics ? ' https://static.cloudflareinsights.com' : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  // Marketing videos are served from the media host (lib/marketing/media.ts),
  // not from public/, so large binaries stay out of the repository.
  "media-src 'self' https://media.answerloops.com",
  "font-src 'self' data:",
  `connect-src 'self' https://api.stripe.com${cloudflareAnalytics ? ' https://cloudflareinsights.com' : ''}${posthogOrigin ? ` ${posthogOrigin}` : ''}${isDev ? ' ws: wss:' : ''}`,
  "frame-src 'self' https://js.stripe.com https://*.js.stripe.com https://hooks.stripe.com https://checkout.stripe.com",
  "object-src 'none'",
  "base-uri 'self'",
].join('; ')

// Headers applied to every route except the embeddable widget — see below.
const frameBlockingHeaders = [
  // Block clickjacking — page cannot be embedded in any iframe
  { key: 'X-Frame-Options', value: 'DENY' },
  // Resource policy plus CSP frame protection (overrides X-Frame-Options in modern browsers)
  { key: 'Content-Security-Policy', value: `${resourcePolicy}; frame-ancestors 'none'` },
]

// The homepage is the one marketing page that may be previewed in a live
// iframe on buildhop.io. Same resource policy as every other route; only the
// frame-ancestors directive widens, from 'none' to self plus BuildHop. No
// X-Frame-Options here: it cannot express an allow-list, and a DENY would
// block the preview in browsers that still honour it.
const buildhopPreviewHeaders = [
  {
    key: 'Content-Security-Policy',
    value: `${resourcePolicy}; frame-ancestors 'self' https://buildhop.io https://www.buildhop.io`,
  },
]

const baseSecurityHeaders = [
  // Prevent MIME-type sniffing — browser must honour declared Content-Type
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  // Don't send full referrer to third-party origins
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  // Disable browser features this app never uses. `payment` is the
  // exception: Stripe's embedded Checkout iframe (js.stripe.com) needs the
  // Payment Request API to initialize its own UI, even for plain card entry
  // — with payment=() disabled outright, the iframe mounts but silently
  // renders nothing, no error surfaced anywhere, on both the account's test
  // and live Stripe keys. Allowing self + Stripe's origin here is what lets
  // that delegation reach the iframe at all.
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=(self "https://js.stripe.com")',
  },
  // Force HTTPS for 2 years once visited over HTTPS (prod only — ignored over HTTP)
  {
    key: 'Strict-Transport-Security',
    value: 'max-age=63072000; includeSubDomains; preload',
  },
]

const securityHeaders = [...frameBlockingHeaders, ...baseSecurityHeaders]

// Every page id that used to live in docs.json's nav tree (Mintlify served
// each at `docs.answerloops.com/<id>`). We now serve the same content at
// `/docs/<id>` inside this app, so every old URL needs a redirect or the
// migration breaks inbound links, SEO, and public/llms.txt references —
// see issue #197. Built from the nav tree itself rather than hand-typed so
// it can never drift from the actual page inventory.
function collectDocPageIds(nav: typeof docsNav): string[] {
  const ids: string[] = [];
  for (const group of nav.navigation.groups) {
    for (const page of group.pages) {
      ids.push(page);
    }
  }
  return ids;
}

// Pages whose content now lives on another page. Each old path keeps working
// on every host with a permanent redirect, so links, bookmarks and search
// results from before the merge still land somewhere useful.
const MERGED_DOC_PAGES: Record<string, string> = {
  'self-hosting/ai-providers': 'product/ai-config',
  'self-hosting/slack-app': 'integrations/slack',
  'self-hosting/telegram-bot': 'integrations/telegram',
  // Renamed when the page was retitled; Search Console still reports the old
  // URL as a 404. Both old slugs point straight at the current page, because
  // redirects do not chain.
  'product/widget': 'product/ai-chat',
  // Renamed again when the feature became AI Chat.
  'product/chat-widget': 'product/ai-chat',
  // Renamed from AI deflection to Automatic replies (issue #716).
  'product/ai-deflection': 'product/automatic-replies',
};

// The hand-written API reference page was replaced by a generated,
// multi-page Agent API reference (see scripts/generate-api-reference.mjs);
// its old single-page slug now resolves to the new section's overview page.
// The self-hosting Stripe page was dropped outright (internal-ops setup
// detail, not relevant to self-hosters running their own instance) — its
// old URL falls back to the general env-vars page rather than 404ing.
const LEGACY_SLUG_OVERRIDES: Record<string, string> = {
  'reference/api-endpoints': 'reference/api/overview',
  'self-hosting/stripe': 'self-hosting/environment-variables',
  ...MERGED_DOC_PAGES,
};

const legacyDocPageIds = collectDocPageIds(docsNav);

const withMDX = createMDX();

// The Docker build sets NEXT_OUTPUT_STANDALONE=1 so the production image ships
// .next/standalone (server.js plus only the traced node_modules files) instead
// of the full dependency tree. Left off elsewhere so `next start` keeps working
// for local runs and the e2e server.
const standalone = process.env.NEXT_OUTPUT_STANDALONE === '1'

const nextConfig: NextConfig = {
  ...(standalone ? { output: 'standalone' as const } : {}),
  // Files loaded by a path built at runtime, which file tracing cannot follow.
  // Without them the standalone image is missing them:
  //  - pdf-parse's worker: lib/ingest/file-parsers.ts points pdf-parse at it,
  //    and uploaded PDFs cannot be parsed without it.
  //  - Sentry's vendored ESM hook: registered as a loader hook at startup;
  //    without it Sentry logs a warning and records no channel-based spans.
  outputFileTracingIncludes: {
    '/*': [
      './node_modules/pdf-parse/dist/worker/**/*',
      './node_modules/.pnpm/@sentry+server-runtime-injection@*/node_modules/@sentry/server-runtime-injection/build/esm/**/*.js',
    ],
  },
  async headers() {
    return [
      // Everything except /widget/* and the homepage keeps the frame-blocking
      // headers. '.+' (not '.*') needs at least one character after the
      // slash, so the pattern cannot match '/' — Next merges matching rules,
      // so the exclusion has to live in the pattern, not in rule order.
      {
        source: '/((?!widget/).+)',
        headers: securityHeaders,
      },
      // Homepage: framable by this site and BuildHop only (see above).
      {
        source: '/',
        headers: [...buildhopPreviewHeaders, ...baseSecurityHeaders],
      },
      // /widget/[widgetToken] exists solely to be iframed — by public/widget.js
      // on this site and on every customer site that embeds the snippet. The
      // global X-Frame-Options: DENY and frame-ancestors 'none' made that
      // impossible: the bubble opened onto a blank panel because the browser
      // refused to render the frame. This route therefore opts out of frame
      // blocking while keeping every other security header.
      //
      // Being embeddable from any origin is the product requirement, not an
      // oversight — a customer embeds this on their own domain. The route
      // renders only a chat UI scoped to the org resolved from the widget
      // token; it exposes no session, no dashboard, and no authenticated
      // action, so there is nothing for a clickjacking frame to hijack.
      {
        source: '/widget/:token',
        headers: baseSecurityHeaders,
      },
      // Let Next.js manage asset caching: production hashes are immutable,
      // while development chunks must refresh as source files change.
      // Marketing + docs pages. These carry no per-visitor content (the
      // header CTA is a client island that calls /api/nav-state after
      // hydration), and the auth proxy is scoped off them in proxy.ts so no
      // session cookie is set — so Cloudflare can hold them at the edge and
      // revalidate in the background. The docs render per request (their
      // header link follows the deployment setting), and this header still
      // applies to those responses. Kept off /pricing, which stays dynamic
      // for its resume-flow redirect. `max-age=0` keeps browsers revalidating
      // while `s-maxage` lets the shared cache serve hits.
      {
        source: '/(agentic-support|privacy|terms)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' },
        ],
      },
      {
        source: '/',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' },
        ],
      },
      {
        source: '/vs/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' },
        ],
      },
      {
        source: '/docs/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=0, s-maxage=3600, stale-while-revalidate=86400' },
        ],
      },
    ]
  },
  async redirects() {
    return [
      // Old Mintlify root ("what is answerLoops") lived at the docs
      // subdomain's `/`. Fumadocs serves the same content at `/docs`.
      {
        source: '/',
        has: [{ type: 'host', value: 'docs.answerloops.com' }],
        destination: '/docs/introduction',
        permanent: true,
      },
      // Railway's Custom Domain only lets one hostname bind per port, and
      // app.answerloops.com is bound to :3000 alongside the marketing site.
      // Land visitors straight on the dashboard instead of the marketing
      // homepage when they hit the app subdomain's root.
      {
        source: '/',
        has: [{ type: 'host', value: 'app.answerloops.com' }],
        destination: '/dashboard',
        permanent: true,
      },
      ...Object.entries(MERGED_DOC_PAGES).map(([from, to]) => ({
        source: `/docs/${from}`,
        destination: `/docs/${to}`,
        permanent: true,
      })),
      ...legacyDocPageIds.map((id) => ({
        source: `/${id}`,
        has: [{ type: 'host' as const, value: 'docs.answerloops.com' }],
        destination: `/docs/${LEGACY_SLUG_OVERRIDES[id] ?? id}`,
        permanent: true,
      })),
      // Every marketing page is reachable on the app subdomain too — Railway's
      // one-hostname-per-port Custom Domain plan means both hosts share this
      // one deployment, so nothing stops app.answerloops.com/pricing from
      // rendering. Left alone, that duplicates every marketing page onto a
      // second indexable host and confuses anything trying to answer "what
      // does this product do" from the app URL. Send each one back to its
      // canonical home on the root marketing domain — exact path and any
      // nested path underneath it (e.g. /docs/introduction, /vs/chatbase).
      ...MARKETING_PAGE_PATHS.flatMap((path) => [
        {
          source: path,
          has: [{ type: 'host' as const, value: 'app.answerloops.com' }],
          destination: `https://answerloops.com${path}`,
          permanent: true,
        },
        {
          source: `${path}/:rest*`,
          has: [{ type: 'host' as const, value: 'app.answerloops.com' }],
          destination: `https://answerloops.com${path}/:rest*`,
          permanent: true,
        },
      ]),
    ]
  },
}

export default withSentryConfig(withMDX(nextConfig), {
  // Only used to upload source maps on build; silently no-ops without a
  // token so local/dev builds and PR CI never need Sentry credentials.
  authToken: process.env.SENTRY_AUTH_TOKEN,
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  silent: true,
  widenClientFileUpload: true,
  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
    automaticVercelMonitors: false,
  },
});
