import { publicPageMetadata } from '@/lib/marketing/metadata'
import { COMPARISON_BUYER_CONTENT } from '@/lib/marketing/comparison-buyer-content'
import type { Metadata } from 'next'
import { notFound } from 'next/navigation'
import { ComparisonPage } from '@/components/marketing/comparison-page'
import { marketingSiteEnabled } from '@/lib/site'
import { OUR_PRICING_MODEL } from '@/lib/marketing/comparison-pricing'

// What Forethought says on forethought.ai/pricing and its platform pages, read
// December 3, 2026. Every plan is "Get a Quote"; no prices are published.

export const dynamic = 'force-dynamic'
export const metadata: Metadata = publicPageMetadata({
  title: COMPARISON_BUYER_CONTENT['forethought'].title,
  description: COMPARISON_BUYER_CONTENT['forethought'].description,
  path: '/vs/forethought',
})
export default function Page() {
  // Not served by a self-hosted install: there is no hosted plan to sell there,
  // and the page would be advertising our pricing from somebody else's domain.
  if (!marketingSiteEnabled()) notFound()

  return (
    <ComparisonPage
      competitor="Forethought"
      slug="forethought"
      source="https://forethought.ai/pricing"
      reviewedOn="December 3, 2026"
      competitorSummary="Forethought, now part of Zendesk, offers AI agents that resolve, triage, and draft replies for enterprise support teams on top of their helpdesk."
      intro={COMPARISON_BUYER_CONTENT['forethought'].directAnswer}
      rows={[
        {
          feature: 'Channels',
          us: 'Discord, Slack, Discourse, Circle, GitHub, Telegram, email, Google Chat, and AI Chat on your website.',
          them: 'Chat, mobile, email, voice, SMS, Slack, and an API.',
        },
        {
          feature: 'Pricing model',
          us: OUR_PRICING_MODEL,
          them: 'Team, Professional, and Enterprise plans, each quoted on request. Forethought describes a platform fee combined with outcome-based pricing.',
        },
        {
          feature: 'AI usage',
          us: 'Included in every plan, up to the plan’s AI reply allowance. You can bring your own AI provider.',
          them: 'Separate AI agents to resolve requests, classify and route tickets, suggest replies to agents, score agent quality, and find knowledge gaps. Some are add-ons.',
        },
        {
          feature: 'Answer workflow',
          us: 'A drafting agent prepares a reply from your guides, a separate review agent checks it, and your team approves by default. Automatic community replies are off by default.',
          them: 'The Solve agent resolves requests from knowledge articles and workflows, and transfers to human agents with context.',
        },
        {
          feature: 'Helpdesk',
          us: 'Its own shared ticket queue for questions the AI does not answer, plus MCP and REST tools.',
          them: 'Works with your helpdesk, with integrations for Zendesk, Salesforce, Intercom, Freshworks, ServiceNow, and others.',
        },
        {
          feature: 'Deployment',
          us: 'Managed plans, or run the AGPL-3.0 application on your own infrastructure.',
          them: 'Hosted service. Forethought’s pages do not list a self-hosted option, and it offers a proof of value instead of a free trial.',
        },
      ]}
      bestFor={{
        us: 'Your customers ask in community channels or on your website, and you want published pricing, control over automatic replies, and the option to self-host.',
        them: 'You run an enterprise support team on an established helpdesk and want AI agents for resolution, triage, agent assistance, and QA.',
      }}
      featuredAlternatives={['zendesk-ai', 'ada', 'intercom', 'pylon']}
    />
  )
}
