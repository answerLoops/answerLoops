import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// What Bettermode lists on bettermode.com/pricing, read December 3, 2026.
// Monthly-equivalent prices: "annual" is billed yearly, "monthly" billed monthly.
const BETTERMODE_STARTER_ANNUAL_DOLLARS = 149
const BETTERMODE_STARTER_MONTHLY_DOLLARS = 199
const BETTERMODE_GROWTH_ANNUAL_DOLLARS = 1500
const BETTERMODE_GROWTH_MONTHLY_DOLLARS = 1750
const BETTERMODE_TOGGY_CORE_DOLLARS = 750
const BETTERMODE_TOGGY_CORE_CREDITS = 2000
const BETTERMODE_TOGGY_EXTRA_CREDIT_CENTS = 30

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Bettermode Alternatives: answerLoops vs Bettermode',
  description:
    'Looking for a Bettermode alternative? Compare answerLoops and Bettermode on where AI answers run, plan pricing, AI search limits, and self-hosting.',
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
      intro="Bettermode is a hosted community platform with AI search available on its Growth plan and up. Compare that to an AI layer that connects to the chat platforms your community already uses."
      rows={[
        {
          feature: 'Where it runs',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website — connects to the platforms your community already uses.',
          them: 'Bettermode is its own hosted community site (forums, groups, activity feed) — AI search lives inside that platform, not layered onto an existing Discord or Slack community.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
          them: `Flat platform price with member and collaborator limits: Starter at $${BETTERMODE_STARTER_ANNUAL_DOLLARS} a month billed yearly ($${BETTERMODE_STARTER_MONTHLY_DOLLARS} billed monthly), Growth at $${BETTERMODE_GROWTH_ANNUAL_DOLLARS.toLocaleString('en-US')} billed yearly ($${BETTERMODE_GROWTH_MONTHLY_DOLLARS.toLocaleString('en-US')} billed monthly), and Premium quoted by sales.`,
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
      faq={[
        {
          question: 'What is the best Bettermode alternative if my community is on Discord or Slack?',
          answer:
            'Bettermode is a place to host a new community, so moving to it means moving your members. answerLoops works the other way: it answers questions from your documentation inside the Discord, Slack, Discourse, Circle, GitHub, or Telegram community you already have, and sends anything it can’t answer to a shared ticket queue.',
        },
        {
          question: 'Do I need Bettermode’s Growth plan for AI answers?',
          answer: `Bettermode’s pricing page lists Ask AI and federated search as not included on Starter and included from Growth, which is $${BETTERMODE_GROWTH_ANNUAL_DOLLARS.toLocaleString('en-US')} a month billed yearly. Every answerLoops plan includes AI replies, starting at ${formatPrice(standard.priceMonthly)} a month.`,
        },
        {
          question: 'Is answerLoops priced per seat?',
          answer: `No. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need rather than how many people are on your team.`,
        },
        {
          question: 'Can I self-host a Bettermode alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
