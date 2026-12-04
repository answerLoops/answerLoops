import { publicPageMetadata } from '@/lib/marketing/metadata'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { PLANS } from '@/lib/billing/plans'
import { formatPrice } from '@/lib/marketing/pricing'

// kapa.ai/pricing, read December 3, 2026, publishes no prices. It says Growth
// is a platform fee plus a committed monthly answer volume, with overages at
// the same rate; pricing is per answer with unlimited seats; Starter is free
// for 14 days with no credit card.

const { standard, pro } = PLANS

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: 'Kapa.ai Alternatives: answerLoops vs Kapa.ai',
  description:
    'Looking for a Kapa.ai alternative? Compare answerLoops and Kapa.ai on channels, per-answer vs flat pricing, published prices, and self-hosting.',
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
      intro="Kapa.ai is a hosted AI support agent for technical documentation. Compare it with an AI layer covering nine channels, including Telegram, Discourse, Circle, and email, with published prices and a self-hosted option."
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
          us: `Flat monthly plan per workspace: ${formatPrice(standard.priceMonthly)} for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}. No per-seat charge.`,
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
      featuredAlternatives={['intercom', 'chatbase', 'pylon', 'plain']}
      faq={[
        {
          question: 'What is the best Kapa.ai alternative for community support?',
          answer:
            'If your community asks questions in Discourse, Circle, Telegram, GitHub, or email as well as Discord and Slack, answerLoops answers them in each of those places from your documentation, has a second AI check each draft, and sends anything it can’t answer to a shared ticket queue.',
        },
        {
          question: 'How much does Kapa.ai cost compared with answerLoops?',
          answer: `Kapa’s pricing page does not publish prices. It describes Growth as a platform fee plus a committed monthly answer volume. answerLoops publishes its prices: ${formatPrice(standard.priceMonthly)} a month for an estimated ${(standard.deflectionsPerMonth ?? 0).toLocaleString('en-US')} AI replies, or ${formatPrice(pro.priceMonthly)} for ${(pro.deflectionsPerMonth ?? 0).toLocaleString('en-US')}.`,
        },
        {
          question: 'Is answerLoops priced per seat?',
          answer: `No. answerLoops plans are a flat monthly price per workspace, starting at ${formatPrice(standard.priceMonthly)} a month, and the price depends on how many AI replies you need rather than how many people are on your team.`,
        },
        {
          question: 'Can I self-host a Kapa.ai alternative?',
          answer:
            'Yes. answerLoops is open source under AGPL-3.0, so you can run the full application on your own infrastructure with your own AI provider, or use a managed plan instead.',
        },
      ]}
    />
  )
}
