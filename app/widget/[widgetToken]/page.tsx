import { headers } from 'next/headers'
import { notFound } from 'next/navigation'
import { getOrgByWidgetToken } from '@/lib/db/queries/widgets'
import {
  isEmbedAllowed,
  normalizeHost,
  parseAllowedOrigins,
  resolveEmbedOrigin,
} from '@/lib/widget/origin'
import { mintRenderToken, mintTestRenderToken } from '@/lib/widget/render-token'
import { isWidgetPageLoad, readFetchMetadata } from '@/lib/widget/fetch-metadata'
import { WidgetChat } from './widget-chat'
import { EmbedRefused } from './embed-refused'
import { clientIp } from '@/lib/http/client-ip'
import { rateLimitShared } from '@/lib/ratelimit'
import { orgHasFeature } from '@/lib/billing/entitlements-server'
import { getWidgetLogoVersion } from '@/lib/db/queries/widget-logos'
import { widgetLogoPath } from '@/lib/widget/logo'
import { brandPalette } from '@/lib/widget/appearance'
import { isSignedInMember, mayOpenOnOwnHost } from '@/lib/widget/own-host-embed'
import { widgetUsageLimits } from '@/lib/widget/usage-limits'

export const dynamic = 'force-dynamic'

// Each allowed render mints a short-lived token that unlocks the chat and lead
// endpoints, so rendering is throttled per client address and per widget,
// with limits from lib/widget/usage-limits.ts. Generous for a real visitor
// (one render per page view).
const RENDER_WINDOW_MS = 60_000

// Widget tokens are 48 hex characters (see lib/db/queries/widgets.ts); checked
// before the value is used as rate-limit key material.
const WIDGET_TOKEN_PATTERN = /^[0-9a-f]{48}$/

interface Props {
  params: Promise<{ widgetToken: string }>
  searchParams?: Promise<{ test?: string }>
}

export default async function WidgetPage({ params, searchParams }: Props) {
  const { widgetToken } = await params
  if (!WIDGET_TOKEN_PATTERN.test(widgetToken)) notFound()
  const org = await getOrgByWidgetToken(widgetToken)
  if (!org) notFound()

  // The allowlist is enforced here rather than on the chat endpoint because
  // this is the only request that carries the embedding page's identity. The
  // chat call is made from inside this iframe and is same-origin to us, so its
  // Origin header is our own hostname — see lib/widget/origin.ts.
  const headerList = await headers()
  const embedOrigin = resolveEmbedOrigin(headerList.get('referer'))
  const selfHost = normalizeHost(headerList.get('host'))
  const allowedOrigins = parseAllowedOrigins(org.widget_allowed_origins)
  let decision = isEmbedAllowed(embedOrigin, allowedOrigins, selfHost)
  // A page on this instance's own host only counts for the widgets that may
  // open there (lib/widget/own-host-embed.ts); any other widget is decided on
  // its listed domains alone.
  if (decision.viaOwnHost && !(await mayOpenOnOwnHost(org, widgetToken))) {
    decision = isEmbedAllowed(embedOrigin, allowedOrigins, null)
  }

  // The AI Chat page's test panel asks for test mode with ?test=1, and only the
  // session decides whether it gets it. Refused rather than served as a normal
  // chat, so an expired sign-in never turns test questions into visitor ones.
  // Checked ahead of the domain list, so the message says to sign in.
  const testMode = (await searchParams)?.test === '1'
  if (testMode && !(await isSignedInMember(org.id))) {
    return (
      <div className="flex h-full items-center justify-center bg-white p-6">
        <p className="max-w-xs text-center text-sm text-gray-600">
          Sign in to this workspace again to test the chat.
        </p>
      </div>
    )
  }

  if (!decision.allowed) {
    // Rendered rather than 404'd so whoever embedded it sees why, in the panel
    // where they expect the chat. A blank iframe would send them hunting
    // through logs for a configuration step nobody told them about.
    return <EmbedRefused reason={decision.reason ?? 'origin-not-allowed'} origin={embedOrigin} />
  }

  // On an allowed site the page renders only when the browser reports it was
  // loaded the way the widget is shown: inside an iframe on a listed domain,
  // or also as its own tab on this instance's own host (the Settings preview).
  // Browsers that send no fetch metadata are decided by the check above alone.
  // See lib/widget/fetch-metadata.ts.
  const fetchMetadata = readFetchMetadata(headerList)
  if (!isWidgetPageLoad(fetchMetadata, decision.viaOwnHost === true)) {
    return <EmbedRefused reason="not-embedded" origin={embedOrigin} />
  }

  const ip = clientIp({ headers: headerList })
  const limits = widgetUsageLimits()
  const [ipLimit, tokenLimit] = await Promise.all([
    rateLimitShared(`widget-render-ip:${ip}`, limits.loadsPerAddressPerMinute, RENDER_WINDOW_MS),
    rateLimitShared(`widget-render-token:${widgetToken}`, limits.loadsPerWidgetPerMinute, RENDER_WINDOW_MS),
  ])
  if (!ipLimit.ok || !tokenLimit.ok) {
    return (
      <div className="flex h-full items-center justify-center bg-white p-6">
        <p className="max-w-xs text-center text-sm text-gray-600">
          This chat is busy right now. Please try again in a minute.
        </p>
      </div>
    )
  }

  const whiteLabel = await orgHasFeature(org.id, 'white_label_widget')

  // Title, welcome message and brand color are customization, so they apply only
  // on a plan that includes it, the same check that removes the answerLoops
  // branding. Anything else gets the default look.
  const appearance = whiteLabel ? org.widget_appearance : null
  const brandStyle = appearance?.brandColor ? brandPalette(appearance.brandColor) : null
  // The workspace's own logo, on the same plan check. Without one (or without the
  // plan) the chat shows the answerLoops mark.
  const logo = whiteLabel ? await getWidgetLogoVersion(org.id) : null
  const logoUrl = logo ? widgetLogoPath(widgetToken, logo.etag) : null

  // Only true when this request is embedded on the org's own instance (the
  // Settings preview link, or a self-host testing the widget on localhost) —
  // never on a real customer's site, since it is only set when this render was
  // allowed by the own-host rule above.
  // Gates whether the chat route's config-error message names the missing
  // AI provider: safe for the org owner testing their own setup, but never
  // shown to an anonymous customer-site visitor (see NoAIProviderConfiguredError
  // handling in app/api/widget/chat/route.ts).
  const isSelfPreview = decision.viaOwnHost === true

  // Minted only now that isEmbedAllowed() has passed, and required by the
  // chat/lead endpoints on every call — see lib/widget/render-token.ts for
  // why the allowlist above otherwise gates nothing but this page's own render.
  // Bound to this client address: the iframe's later fetches come from the
  // same browser, so a token copied elsewhere does not verify.
  const renderToken = testMode ? mintTestRenderToken(widgetToken, ip) : mintRenderToken(widgetToken, ip)

  // Visitors can flag an answer on the plans that have the Review queue, which
  // is where those flags are read. Not in the owner's own preview, where a test
  // question would otherwise be flagged into their real list. That preview is
  // the Settings link opened as its own tab, which the browser reports as a
  // top-level "document" request. A widget embedded in a page on this same
  // instance (our own marketing and docs pages, or a self-host's own site) is
  // also "self" by referer, but is a real visitor in an iframe, so it keeps the
  // thumbs. The browser sets this header and a page cannot change it.
  const openedAsOwnTab = isSelfPreview && fetchMetadata.dest === 'document'
  const answerFlagsEnabled = !testMode && !openedAsOwnTab && (await orgHasFeature(org.id, 'kb_review_queue'))

  return (
    <WidgetChat
      widgetToken={widgetToken}
      renderToken={renderToken}
      orgName={org.name}
      showBranding={!whiteLabel}
      isSelfPreview={isSelfPreview || testMode}
      testMode={testMode}
      leadCaptureMode={testMode ? 'off' : org.widget_lead_capture_mode}
      title={appearance?.title ?? null}
      welcome={appearance?.welcome ?? null}
      starterQuestions={appearance?.starterEnabled ? appearance.starterQuestions : []}
      brandStyle={brandStyle}
      logoUrl={logoUrl}
      answerFlagsEnabled={answerFlagsEnabled}
      sourceLinksEnabled={appearance?.sourceLinksEnabled ?? false}
    />
  )
}
