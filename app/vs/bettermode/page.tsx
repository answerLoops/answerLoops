import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { formatPrice } from '@/lib/marketing/pricing'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What Bettermode lists on bettermode.com/pricing, read December 3, 2026.
// Monthly-equivalent prices: "annual" is billed yearly, "monthly" billed monthly.
const BETTERMODE_STARTER_ANNUAL_DOLLARS = 149
const BETTERMODE_STARTER_MONTHLY_DOLLARS = 199
const BETTERMODE_GROWTH_ANNUAL_DOLLARS = 1500
const BETTERMODE_GROWTH_MONTHLY_DOLLARS = 1750
const BETTERMODE_TOGGY_CORE_DOLLARS = 750
const BETTERMODE_TOGGY_CORE_CREDITS = 2000
const BETTERMODE_TOGGY_EXTRA_CREDIT_CENTS = 30


export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['bettermode'].title,
  description: COMPARISON_BUYER_CONTENT['bettermode'].description,
  path: '/vs/bettermode',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Bettermode"
      slug="bettermode"
      source="https://bettermode.com/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Bettermode is a hosted community platform — forums, groups, activity feeds, and gamification — with AI and federated search included from its Growth plan up."
      intro={COMPARISON_BUYER_CONTENT['bettermode'].directAnswer}
      rows={[
        {
          feature: 'Where it runs',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website — connects to the platforms your community already uses.',
          them: 'Bettermode is its own hosted community site (forums, groups, activity feed) — AI search lives inside that platform, not layered onto an existing Discord or Slack community.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Platform price with member and collaborator limits: Starter at $${BETTERMODE_STARTER_ANNUAL_DOLLARS} a month billed yearly ($${BETTERMODE_STARTER_MONTHLY_DOLLARS} billed monthly), Growth at $${BETTERMODE_GROWTH_ANNUAL_DOLLARS.toLocaleString('en-US')} billed yearly ($${BETTERMODE_GROWTH_MONTHLY_DOLLARS.toLocaleString('en-US')} billed monthly), and Premium quoted by sales.`,
        },
        {
          feature: 'AI usage',
          us: 'Included in every hosted plan, up to the plan’s AI reply allowance, with no separate AI add-on. You can connect your own AI provider instead.',
          them: `Ask AI and federated search are not included on Starter, and are included on Growth and Premium. Bettermode’s Toggy agent is sold separately, at $${BETTERMODE_TOGGY_CORE_DOLLARS} a month for ${BETTERMODE_TOGGY_CORE_CREDITS.toLocaleString('en-US')} credits, with extra credits at ${formatPrice(BETTERMODE_TOGGY_EXTRA_CREDIT_CENTS)} each.`,
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from your workspace knowledge, a separate review agent checks it against the retrieved sources, and automatic replies go out when enabled and above the configured confidence threshold.',
          them: 'AI and federated search are built into Bettermode’s own forum and discussion surfaces.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Bettermode’s pricing page lists US or EU data residency on Amazon Web Services and does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'You want AI answers inside the chat platforms your community already lives in, AI included at every tier, or the option to self-host.',
        them: 'You’re building a new branded community site from scratch — forums, groups, gamification — and want AI search once you’re on the Growth plan or above.',
      }}
      featuredAlternatives={['khoros-aurora-ai', 'kapa-ai', 'chatbase', 'intercom']}
    />
  )
}
