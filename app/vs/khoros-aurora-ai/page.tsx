import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// Khoros publishes no prices: khoros.com/pricing redirects to khoros.ai/pricing,
// which (read December 3, 2026) lists no plans or prices, only demo requests.
// The product claims below were checked against khoros.ai/aurora on
// December 4, 2026.


export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['khoros-aurora-ai'].title,
  description: COMPARISON_BUYER_CONTENT['khoros-aurora-ai'].description,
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
      intro={COMPARISON_BUYER_CONTENT['khoros-aurora-ai'].directAnswer}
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
          us: OUR_PRICING_MODEL,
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
    />
  )
}
