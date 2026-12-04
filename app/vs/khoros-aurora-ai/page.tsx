import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// Khoros publishes no prices: khoros.com/pricing redirects to khoros.ai/pricing,
// which (read December 3, 2026) lists no plans or prices, only demo requests.
// The product claims below were checked against khoros.ai/aurora on
// December 4, 2026.

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Khoros Alternatives: answerLoops vs Khoros Aurora AI',
  description:
    'Looking for a Khoros alternative? Compare answerLoops and Khoros Aurora AI on where answers run, published vs quoted pricing, and self-hosting.',
  path: '/vs/khoros-aurora-ai',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Khoros Aurora AI"
      slug="khoros-aurora-ai"
      source="https://khoros.ai/aurora/"
      reviewedOn="December 4, 2026"
      competitorSummary="Aurora AI is Khoros's AI layer for its enterprise community platform — grounded, cited answers alongside AI moderation and workflow automation, built for forums, knowledge base, ideas, events, and groups."
      intro="Khoros Aurora AI layers grounded answers, moderation, and workflow automation onto the Khoros enterprise community platform. Compare that to an AI layer that connects to the chat platforms your community already uses."
      rows={[
        {
          feature: 'Where it runs',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website — connects to the platforms your community already uses.',
          them: 'Aurora AI runs inside the Khoros community platform itself (forums, knowledge base, ideas, events, groups) — it is part of that platform, not a layer you add to an existing Discord or Slack community.',
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from your workspace knowledge, a separate review agent checks it against the retrieved sources, and automatic replies go out when enabled and above the configured confidence threshold.',
          them: 'Aurora AI’s Answer Assist provides grounded, cited answers when human experts have not already responded, alongside AI Moderation and Orchestrator-driven workflow automation.',
        },
        {
          feature: 'Pricing model',
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
          them: 'Pricing on request. Khoros’s pricing page lists no plans or prices and asks you to request a demo.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Part of the Khoros platform. Khoros’s Aurora AI page does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'You want AI answers inside the chat platforms your community already lives in, transparent published pricing, or the option to self-host.',
        them: 'You already run, or are building, a large enterprise community platform with forums, ideas, and events, and want Khoros’s own AI layered directly into it.',
      }}
      featuredAlternatives={['bettermode', 'kapa-ai', 'zendesk-ai', 'intercom']}
      faq={[
        {
          question: 'What is the best Khoros alternative if my community is on Discord or Slack?',
          answer:
            'Aurora AI runs inside the Khoros community platform, so using it means running your community there. answerLoops answers questions from your documentation inside the Discord, Slack, Discourse, Circle, GitHub, or Telegram community you already have, and sends anything it can’t answer to a shared ticket queue.',
        },
        {
          question: 'How much does Khoros Aurora AI cost?',
          answer: `Khoros does not publish prices; its pricing page asks you to request a demo. answerLoops publishes its prices: ${formatPrice(standard.priceMonthly)} a month for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}.`,
        },
        {
          question: 'Is answerLoops priced per seat?',
          answer: `No. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need rather than how many people are on your team.`,
        },
        {
          question: 'Can I self-host a Khoros alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
