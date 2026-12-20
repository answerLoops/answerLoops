import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What Plain lists on plain.com/pricing, read December 3, 2026.
const PLAIN_FOUNDATION_ANNUAL_DOLLARS = 45
const PLAIN_FOUNDATION_MONTHLY_DOLLARS = 55
const PLAIN_HORIZON_ANNUAL_DOLLARS = 99
const PLAIN_HORIZON_MONTHLY_DOLLARS = 139
const PLAIN_FOUNDATION_CREDITS = 1000
const PLAIN_HORIZON_CREDITS = 2500
const PLAIN_CREDITS_PER_RESOLUTION = 100

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['plain'].title,
  description: COMPARISON_BUYER_CONTENT['plain'].description,
  path: '/vs/plain',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Plain"
      slug="plain"
      source="https://www.plain.com/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Plain offers a B2B support workspace, AI assistants and agents, workflows, and APIs."
      intro={COMPARISON_BUYER_CONTENT['plain'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Slack, Microsoft Teams, Discord, email, chat, and a customer portal.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: `Per user per month: Foundation at $${PLAIN_FOUNDATION_ANNUAL_DOLLARS} billed annually ($${PLAIN_FOUNDATION_MONTHLY_DOLLARS} monthly) and Horizon at $${PLAIN_HORIZON_ANNUAL_DOLLARS} billed annually ($${PLAIN_HORIZON_MONTHLY_DOLLARS} monthly), with Frontier quoted.`,
        },
        {
          feature: 'AI usage',
          us: 'AI replies are included up to the plan’s allowance. Drafts held for your team do not count against it.',
          them: `AI runs on credits: ${PLAIN_FOUNDATION_CREDITS.toLocaleString('en-US')} a month on Foundation and ${PLAIN_HORIZON_CREDITS.toLocaleString('en-US')} on Horizon. Plain lists its Customer Agent at ${PLAIN_CREDITS_PER_RESOLUTION} credits per resolution, with more credits available to buy.`,
        },
        {
          feature: 'Answer workflow',
          us: 'A drafting agent prepares a reply from your guides, a separate review agent checks it, and your team approves by default. Automatic community replies are off by default.',
          them: 'AI assistants and multiple agents work alongside people, with configurable workflows.',
        },
        {
          feature: 'Knowledge',
          us: 'Shared knowledge from imported sources and promoted resolutions.',
          them: 'Connected knowledge and a knowledge base built from support conversations.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Plain’s pricing page does not list a self-hosted option.',
        },
      ]}
      bestFor={{
        us: 'You manage a community across several channels and want to turn your existing guides into reviewed replies while tracking questions to resolution.',
        them: 'You want a B2B support workspace with multiple AI agents, workflow automation, and an extensible API.',
      }}
      featuredAlternatives={['pylon', 'intercom', 'zendesk-ai', 'kapa-ai']}
    />
  )
}
