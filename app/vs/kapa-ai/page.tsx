import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// kapa.ai/pricing, read December 3, 2026, publishes no prices. It says Growth
// is a platform fee plus a committed monthly answer volume, with overages at
// the same rate; pricing is per answer with unlimited seats; Starter is free
// for 14 days with no credit card.


export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['kapa-ai'].title,
  description: COMPARISON_BUYER_CONTENT['kapa-ai'].description,
  path: '/vs/kapa-ai',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Kapa.ai"
      slug="kapa-ai"
      source="https://www.kapa.ai/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Kapa.ai is a hosted AI support agent for technical products. It answers on your website and help center, your support form, Zendesk, Slack, and Discord."
      intro={COMPARISON_BUYER_CONTENT['kapa-ai'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Your website and help center, your support form, Zendesk, Slack, and Discord, plus an MCP server. No Telegram, Discourse, Circle, or email channel.',
        },
        {
          feature: 'Answer workflow',
          us: 'An answer agent drafts from your workspace knowledge, a separate review agent checks it against the retrieved sources, and automatic replies go out when enabled and above the configured confidence threshold.',
          them: 'Kapa auto-replies to mentions and, in forum channels, to new posts, grounded in ingested documentation and community sources.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: 'Per answer, with unlimited seats. Kapa’s pricing page publishes no prices: Growth is a platform fee plus a monthly answer volume you commit to, with overages at the same rate, and Enterprise is by demo. Starter is free for 14 days.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Kapa’s pricing page lists EU hosting on Enterprise and does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'You need Telegram, Discourse, Circle, or email alongside Discord and Slack, want published pricing, or need to self-host.',
        them: 'You’re a developer-tool company that wants a docs-focused answer bot with deep ingestion across 40+ technical source types and doesn’t need self-hosting or channels beyond Discord, Slack, Zendesk, and the web.',
      }}
      featuredAlternatives={['inkeep', 'intercom', 'chatbase', 'pylon']}
    />
  )
}
